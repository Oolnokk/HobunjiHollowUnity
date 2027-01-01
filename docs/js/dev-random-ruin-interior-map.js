// Dev Random Test Ruin — proper session-only building interior backed by the exact
// Debris-ifier V50 generator. Unlike the earlier arena harness, this registers a
// real map_i_* record in the game's existing _buildingScenes map and enters it
// through the normal area/scene lifecycle. No generated seed/state is saved.
(() => {
  'use strict';

  const DS = window.DynamicSurfaces;
  const DevSpawner = window.DevSpawner;
  const GridTileAccessors = window.GridTileAccessors;
  const TileOccupancy = window.DevRandomRuinTileOccupancy;
  const Solvability = window.DevRandomRuinSolvability;
  if (!DS || !DevSpawner || !GridTileAccessors || !TileOccupancy || !Solvability) return;

  const MAP_ID = 'map_i_dev_random_ruin';
  const SCOPE = 'dev-random-ruin-interior';
  const SOURCE_SHA = '038a5d54c66b0ae2a9ceeb66967b9e5c32b616040f40b503eec59d5331885f40';
  const RUIN_TILE_SCALE = 2; // V50 authors 0.5-world-unit cells; runtime expands them to 1.0 so entrances/corridors have player-safe clearance.
  const PAD = 2;
  let entryPadX=PAD,entryPadZ=PAD; // Placement of the current V50 entry room used by floor projection, physics, and collision audit.
  const PLAYER_RADIUS = 0.28;
  const BLOCK_PUSH_HOLD_S = 0.14; // Brief bracing before walking into a block moves it.
  const BLOCK_PUSH_SLIDE_S = 0.24; // One authored grid step takes a quarter second.
  const CONTROL_RANGE = 1.65;
  const MAX_STEP_HEIGHT = 0.42;
  const FALL_MS = 650;
  const TRANSITION_FALLBACK_MS = 1600; // Dev-only escape hatch when the normal fade lifecycle is unavailable (e.g. title/dev harness state).
  const GENERATOR_FRAME_TIMEOUT_MS = 30000; // Gives the hidden V50 iframe enough time to finish parser/startup work on slower browsers and CI before reporting a real bootstrap failure.
  const MAX_SOLVABILITY_ATTEMPTS = 6; // Rejects impossible candidates before entry while keeping generation bounded.
  const moduleRoll=(seed,salt)=>((Math.imul((Number(seed)>>>0)^salt,1664525)+1013904223)>>>0)/4294967296; // Independent deterministic rolls for post-generation encounter and offering selection.
  const PUZZLE_OPTIONS_STORAGE_KEY = 'hobunji.devRandomRuinPuzzleOptions.v2'; // v2 intentionally drops the fragile first-pass mechanisms from the shipped simple-puzzle defaults.
  const SINGLE_ROOM_PUZZLE_KEY = 'hobunji.devRuinSingleRoomPuzzle.v1'; // Remembers the mobile puzzle selector across dev sessions.
  const DARKNESS_SETTINGS_STORAGE_KEY = 'hobunji.devRandomRuinDarkness.v1'; // Used to persist the test-only darkness toggle and severity without changing real den lighting.
  const DEFAULT_DARKNESS_SETTINGS = Object.freeze({ enabled:false, severity:1 }); // Theme darkness is always active; enabling the dev toggle only permits a severity override.
  const DEFAULT_PUZZLE_OPTIONS = Object.freeze({ pressurePlate:false, brazier:false, glyphObelisk:true, stackedObelisk:false, linkedCubePillars:false, nestedRoom:false, safePath:true, ropeSwing:true, ropeChain:true, hallwayTraps:false, lavaBasin:true, sanctum:true, maxPerRoom:0 }); // First playable pass keeps only the proven projectile activator from V50; the three parent-runtime families below are intentionally simple and non-locking.
  const PUZZLE_OPTION_ROWS = Object.freeze([ // Only the simple-mode families are user-facing; disabled V50 families remain false in the normalized payload.
    ['glyphObelisk','Projectile glyph targets'],
    ['safePath','Safe-path pressure grids'],
    ['ropeSwing','Rope swing traversal'],
    ['ropeChain','Bottomless rope-to-rope hallways'],
    ['lavaBasin','Deep lava basin rope rooms'],
    ['sanctum','Blue braziers, Great Door and lich sanctum'],
  ]);

  let deps = null;
  let buildingScenes = null;
  let gridDeps = null;
  let ruin = null;
  let returnAnchor = null;
  let generatorFrame = null;
  let generatorApi = null;
  let lastGenerationAudit = null; // Retains rejected-seed diagnostics even when no ruin is ultimately entered.
  let darknessSettings = null; // Cached test-only lighting controls read by CloudForestFog at overlay draw time.
  let frameLastMs = performance.now();
  let lastPresentationElevation = null; // Used as the ruin's authoritative stand height consumed by the normal game.js player/body/attachment render path.

  function clearRuinPresentationHeight() {
    lastPresentationElevation = null;
    presentationSink = 0;
  }

  // Ordinary ruins choose deterministic Harlyao tradition dyes; only named guardians use their special inverse-robe Body C.
  function traditionWalls(theme, seed) {
    const glyph = window.SpecialHarlyaoLiches?.defFor?.(theme)?.glyph;
    const hues = window.HarlyaoLichCombat?.TYPE_DEFS?.[theme]?.hues || [];
    const catalog = window.ScratchbonesAccount?.getDyeCatalog?.() || window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || [];
    const variants = ['pure','muted','dusty','dark_muted']; // Matches the ordinary lich wardrobe's HUE_VARIANTS.
    const palette = variants.flatMap(variant=>hues.map(hue=>'dye:CLOTH:'+variant+'_'+hue))
      .map(id=>catalog.find(entry=>entry.id===id)?.hex).filter(hex=>/^#[0-9a-f]{6}$/i.test(hex||''));
    const index = (Number(seed)>>>0)%Math.max(1,palette.length); // One stable selected color across all surfaces in this ruin.
    const ink = palette[index] || ({tothal:'#4fa7b5',hronal:'#e18a43',kanthic:'#aa76d1'})[theme] || '#c7a58c';
    return glyph ? { tradition:true, patternId:glyph, ink } : undefined;
  }

  function syncRuinPresentationHeight(worldY) {
    const elevation = Number(worldY); // Used to publish one dynamic-floor height without directly repositioning any player presentation object.
    if (!Number.isFinite(elevation)) return false;
    lastPresentationElevation = elevation;
    return true;
  }

  // Plasm immersion: a cosmetic depth subtracted from the presented stand height. A separate offset (not a rewrite of the
  // stand height) because shaft platforms re-publish their own support height every frame, which used to erase the sink.
  let presentationSink = 0;
  function setPresentationSink(depth) { presentationSink = Math.max(0, Number(depth) || 0); }
  function getPlayerSupportY(standY = lastPresentationElevation) {
    if (!ruin || deps?.getCurrentArea?.() !== MAP_ID) return null;
    return Number.isFinite(standY) ? standY - presentationSink : null;
  }
  function getPlayerGroundSupportY() {
    if (!ruin || deps?.getCurrentArea?.() !== MAP_ID) return null;
    return Number.isFinite(ruin.supportY) ? ruin.supportY : null; // Physical support used for hazard contact, unaffected by the cosmetic sinking offset.
  }
  function acceptFreeJumpLanding(worldY) {
    const y=Number(worldY); // Authoritative feet height at a confirmed ground landing, not a visual-animation offset.
    if(!ruin||deps?.getCurrentArea?.()!==MAP_ID||!Number.isFinite(y))return false;
    const x=deps.player.x/deps.TILE,z=deps.player.y/deps.TILE;
    const surface=DS.sampleSupport?.(x,z,{minY:y-.08,maxY:y+.08,pad:.02});
    ruin.supportY=y;ruin.supportId=surface?.id||null;
    ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
    ruin.lastSafePx={...ruin.lastAcceptedPx};
    ruin.falling=null; // Jump already landed through FallSystem; don't apply a second legacy drop.
    syncRuinPresentationHeight(y);
    return true;
  }
  function getGroundSupportYAt(x, z) {
    if (!ruin || deps?.getCurrentArea?.() !== MAP_ID || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    const ground=DS.sampleSupport?.(x,z,{minY:-60,maxY:60,pad:.02}); // Spell impacts sample the actual ruined terrain, including lower/sunken floors.
    return Number.isFinite(ground?.y) ? ground.y : null;
  }

  function setPlayerWorldPoint(point, options = {}) {
    if (!point || !deps?.player || !deps?.TILE) return false;
    const x = Number(point.x);
    const z = Number(point.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    const suppliedY = Number(point.y);
    const grounded = options.grounded !== false;
    const checkpointTravel = grounded && options.checkpointTravel === true; // Only real checkpoint teleports cancel the old jump owner; rope landing and ordinary placement retain their contracts.
    if (checkpointTravel && (!ruin || !Number.isFinite(suppliedY) || window.DevRandomRuinSimplePuzzles?.ownsPlayerMotion?.())) return false;
    let support = null;
    if (grounded) {
      const centerY = Number.isFinite(suppliedY) ? suppliedY : 0;
      support = DS.sampleSupport?.(x, z, { minY:centerY - .45, maxY:centerY + .45, pad:.02 }) || null;
      if (checkpointTravel && options.requireStorySupport === true && !support) {
        const grid = shaftAt(x,z,centerY); // A structural shaft gallery can have voxel support without a separate dynamic surface record.
        const level = grid?.yToLevel(centerY + 1e-5);
        const col = grid?.xToCol(x), row = grid?.zToRow(z);
        if (grid && Math.abs(grid.levelToY(level)-centerY) < .08 && grid.inBounds(col,row,level) && grid.canStand(col,row,level)) {
          support = { id:`shaft:${col},${row},${level}`, y:centerY };
        } else return false; // Never silently select the platform on the story below.
      }
      if (!support && !checkpointTravel) support = DS.sampleSupport?.(x, z, { minY:-8, maxY:12, pad:.02 }) || null;
    }
    const y = Number.isFinite(suppliedY) ? suppliedY : Number(support?.y) || 0;
    if (checkpointTravel) window.PlayerJump?.reset?.(); // Clear old supported/airborne feet before committing the new story.
    deps.player.x = x * deps.TILE;
    deps.player.y = z * deps.TILE;
    deps.player.vx = 0;
    deps.player.vy = 0;
    if (ruin && grounded) {
      ruin.supportId = support?.id || null;
      ruin.supportY = y;
      ruin.lastAcceptedPx = { x:deps.player.x, y:deps.player.y };
      ruin.lastSafePx = { ...ruin.lastAcceptedPx };
      ruin.falling = null;
      ruin.obeliskFall=null;ruin.obeliskAttachedY=null;ruin.obeliskAttachedId=null;ruin.airPeakY=null; // Teleports cancel old fall state.
      if (checkpointTravel) deps.player.physicalFeetY = y; // Rendering and the next physics tick start at the same destination elevation.
    }
    syncRuinPresentationHeight(y);
    if (options.snapCamera !== false) deps._snapCameraTarget?.();
    return true;
  }

  function setMechanismTarget(mechanismId, target = 1) {
    const mechanism=ruin?.mechanisms?.get?.(String(mechanismId||'')); // Lets modular puzzle composers emit an authoritative mechanism signal without reaching into the ruin runtime's private map.
    if(!mechanism)return false;
    const normalized=clamp(Number(target)||0,0,1);
    mechanism.target=normalized;
    mechanism.externalTarget=normalized; // Explicit composer signals override stale V50 plate/glyph solveProgress so the visible door/platform actually follows the requested state.
    return true;
  }

  // Seals a mechanism shut until unlockMechanism(); its manual prompt reports
  // why. Used by puzzle composers (e.g. a rope-platform pressure plate).
  function lockMechanism(mechanismId, reason = 'Sealed.') {
    const mechanism=ruin?.mechanisms?.get?.(String(mechanismId||''));
    if(!mechanism)return false;
    mechanism.lockReason=String(reason||'Sealed.');
    mechanism.target=0;
    mechanism.externalTarget=0;
    return true;
  }

  function unlockMechanism(mechanismId, open = true) {
    const mechanism=ruin?.mechanisms?.get?.(String(mechanismId||''));
    if(!mechanism)return false;
    mechanism.lockReason=null;
    mechanism.target=open?1:0;
    mechanism.externalTarget=open?1:0;
    return true;
  }

  function mechanismInfo(mechanismId) {
    const mechanism=ruin?.mechanisms?.get?.(String(mechanismId||''));
    if(!mechanism)return null;
    const data=mechanism.root?.userData||{};
    return { id:mechanism.id, type:mechanism.type, root:mechanism.root, progress:mechanism.progress, locked:!!mechanism.lockReason, gated:!!mechanism.gated, externalTarget:mechanism.externalTarget??null, target:mechanism.target, signalLinked:!!(data.linkedCubePuzzleRoot||data.linkedPressurePlateRoot) };
  }

  function presentationSnapshot() {
    return {
      elevation:lastPresentationElevation,
      bodyY:Number(deps?.playerMesh?.position?.y) || 0,
      shadowY:Number(deps?.playerGroundShadow?.position?.y) || 0,
      renderAuthority:'game-updatePlayerMesh',
    };
  }

  let generationPhase='idle',generationStartedMs=0; // Developer badge and browser smoke report exactly which expensive generation phase is pending.
  const generationMark=phase=>{generationPhase=phase;}; // One phase authority; no logging/allocations inside the V50 renderer.
  let requestedRuinType=null; // The projection selects one exclusive extra wing: Hachutu OR Harlyao, never both.
  let generationLabel=null; // Player-facing ruin name when a wilderness site generated it (null = dev Random Test Ruin).
  function devModeEnabled() {
    try { return localStorage.getItem('hobunjiDevMode') === '1'; } catch (_) { return false; }
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const localCellSize = meta => Number(meta?.cellSize) || 0.5;
  const worldCellSize = meta => localCellSize(meta) * RUIN_TILE_SCALE;
  const scaledWorldWidth = (meta, fallback = 0) => (Number(meta?.worldWidth) || fallback) * RUIN_TILE_SCALE;
  const scaledWorldDepth = (meta, fallback = 0) => (Number(meta?.worldDepth) || fallback) * RUIN_TILE_SCALE;
  function randomSeed() {
    try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] >>> 0; }
    catch (_) { return ((Date.now() ^ Math.floor(performance.now() * 1000)) >>> 0); }
  }
  function generationCandidateSeed(seed, attempt) {
    const base = Number(seed) >>> 0; // Base seed remains the first attempted candidate for reproducible debugging.
    return attempt <= 0 ? base : (base + Math.imul(attempt, 0x9e3779b9)) >>> 0;
  }
  function detach(object) { if (object?.parent) object.parent.remove(object); }

  function normalizePuzzleGenerationOptions(raw = {}) {
    const normalized = { ...DEFAULT_PUZZLE_OPTIONS }; // Used as the complete generator-facing puzzle option object.
    for (const [key] of PUZZLE_OPTION_ROWS) normalized[key] = raw?.[key] !== false;
    normalized.hallwayTraps = false; // Retired projectile obstacle courses cannot be resurrected by a previously saved Settings toggle.
    normalized.maxPerRoom = clamp(Math.floor(Number(raw?.maxPerRoom) || 0), 0, 12);
    return normalized;
  }

  function readPuzzleGenerationOptions() {
    let saved = null; // Used to hold the parsed persisted Settings value when available.
    try { saved = JSON.parse(localStorage.getItem(PUZZLE_OPTIONS_STORAGE_KEY) || 'null'); } catch (_) {}
    return normalizePuzzleGenerationOptions(saved || {});
  }

  function savePuzzleGenerationOptions(options) {
    const normalized = normalizePuzzleGenerationOptions(options); // Used both for persistence and to keep malformed mobile number input out of generator state.
    try { localStorage.setItem(PUZZLE_OPTIONS_STORAGE_KEY, JSON.stringify(normalized)); } catch (_) {}
    return normalized;
  }

  function normalizeDarknessSettings(raw = {}) {
    const rawSeverity = Number(raw?.severity); // Slider value is stored as normalized 0..1 so the lighting module never needs UI-specific percent math.
    return {
      enabled: raw?.enabled === true,
      severity: Number.isFinite(rawSeverity) ? clamp(rawSeverity, 0, 1) : DEFAULT_DARKNESS_SETTINGS.severity,
    };
  }

  function getDarknessSettings() {
    if (!darknessSettings) {
      let saved = null; // Read once, then keep the hot lighting path off localStorage.
      try { saved = JSON.parse(localStorage.getItem(DARKNESS_SETTINGS_STORAGE_KEY) || 'null'); } catch (_) {}
      darknessSettings = normalizeDarknessSettings(saved || DEFAULT_DARKNESS_SETTINGS);
    }
    return { ...darknessSettings };
  }

  function saveDarknessSettings(next) {
    darknessSettings = normalizeDarknessSettings(next);
    try { localStorage.setItem(DARKNESS_SETTINGS_STORAGE_KEY, JSON.stringify(darknessSettings)); } catch (_) {}
    window.CloudForestFog?.refreshLightingOverlay?.(); // Redraw immediately while dragging/toggling instead of waiting for the normal 100ms overlay cadence.
    updateBadge();
    return { ...darknessSettings };
  }

  function bindDungeonMistControls(panel){
    const fog=window.CloudForestFog;
    if(!panel||!fog?.getDungeonMistProfile)return;
    const theme=panel.querySelector('[data-mist-theme]'); // Controls select an independent tradition profile.
    const sliders=[...panel.querySelectorAll('[data-mist-field]')];
    const render=()=>{
      const p=fog.getDungeonMistProfile(theme.value);
      for(const input of sliders){
        const key=input.dataset.mistField;
        const value=key.startsWith('opacity')?p.opacity[Number(key.slice(7))]*100:key==='h'?p.h:p[key]*100;
        if(key.startsWith('opacity'))input.max=theme.value==='kanthic'?'100':'45'; // Every position on the slider changes the actual mist.
        input.value=String(Math.round(value));input.nextElementSibling.textContent=input.value+(key==='h'?'°':'%');
      }
    };
    const commit=()=>{
      if(!devModeEnabled())return;
      const p=fog.getDungeonMistProfile(theme.value);
      for(const input of sliders){
        const key=input.dataset.mistField,value=Number(input.value);
        if(key.startsWith('opacity'))p.opacity[Number(key.slice(7))]=value/100;
        else p[key]=key==='h'?value:value/100;
      }
      fog.setDungeonMistProfile(theme.value,p);
      render();
    };
    theme.addEventListener('change',render);
    for(const input of sliders)input.addEventListener('input',commit);
    panel.querySelector('[data-mist-reset]').addEventListener('click',()=>{if(devModeEnabled()){fog.resetDungeonMistProfile(theme.value);render();}});
    panel.querySelector('[data-mist-export]').addEventListener('click',()=>{
      if(!devModeEnabled())return;
      const url=URL.createObjectURL(new Blob([JSON.stringify(fog.exportDungeonMistProfiles(),null,2)+'\n'],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='dungeon-mist-profiles.json';document.body.appendChild(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    panel.addEventListener('toggle',()=>{if(panel.open){const active=window.DevRandomRuinLichThemes?.activeTheme?.();if([...theme.options].some(o=>o.value===active))theme.value=active;render();}});
    render();
  }

  function bindDarknessControls(row) {
    if (!row || row.dataset.bound === '1') return;
    row.dataset.bound = '1';
    const enabled = row.querySelector('#devRandomRuinDarknessEnabled'); // Toggle that restores the authored den overlay for visual checks.
    const severity = row.querySelector('#devRandomRuinDarknessSeverity'); // 0..100 UI mapped to normalized overlay severity.
    const output = row.querySelector('#devRandomRuinDarknessSeverityValue'); // Mobile-visible live severity readout.
    const render = settings => {
      if (enabled) enabled.checked = settings.enabled;
      if (severity) severity.value = String(Math.round(settings.severity * 100));
      if (output) output.textContent = Math.round(settings.severity * 100) + '%';
    };
    const commit = () => {
      const next = saveDarknessSettings({
        enabled: !!enabled?.checked,
        severity: clamp((Number(severity?.value) || 0) / 100, 0, 1),
      });
      if (output) output.textContent = Math.round(next.severity * 100) + '%';
    };
    render(getDarknessSettings());
    enabled?.addEventListener('change', commit);
    severity?.addEventListener('input', commit);
  }

  function puzzleOptionsFromPanel(panel) {
    const next = readPuzzleGenerationOptions(); // Used as a fallback for controls that are absent from an older/cached Settings DOM.
    for (const checkbox of panel?.querySelectorAll?.('[data-ruin-puzzle-option]') || []) next[checkbox.dataset.ruinPuzzleOption] = !!checkbox.checked;
    const maxInput = panel?.querySelector?.('#devRandomRuinMaxPuzzlesPerRoom'); // Used to read the room puzzle cap from the collapsed panel.
    if (maxInput) next.maxPerRoom = clamp(Math.floor(Number(maxInput.value) || 0), 0, 12);
    return savePuzzleGenerationOptions(next);
  }

  function bindPuzzleOptionsPanel(panel) {
    if (!panel || panel.dataset.bound === '1') return;
    panel.dataset.bound = '1';
    const current = readPuzzleGenerationOptions(); // Used to initialize every generated checkbox and the numeric cap.
    for (const checkbox of panel.querySelectorAll('[data-ruin-puzzle-option]')) {
      checkbox.checked = current[checkbox.dataset.ruinPuzzleOption] !== false;
      checkbox.addEventListener('change', () => puzzleOptionsFromPanel(panel)); // Direct binding avoids unrelated Settings capture/delegation from swallowing dev-only programmatic or touch changes.
    }
    const maxInput = panel.querySelector('#devRandomRuinMaxPuzzlesPerRoom'); // Used to show the persisted room cap without requiring devtools.
    if (maxInput) {
      maxInput.value = String(current.maxPerRoom);
      maxInput.addEventListener('input', () => puzzleOptionsFromPanel(panel));
      maxInput.addEventListener('change', () => puzzleOptionsFromPanel(panel));
    }
  }

  function captureBuildingScenes(injectedDeps) {
    gridDeps = injectedDeps;
    buildingScenes = injectedDeps?._buildingScenes || buildingScenes;
  }
  const nativeGridInit = GridTileAccessors.init;
  GridTileAccessors.init = function (injectedDeps) {
    captureBuildingScenes(injectedDeps);
    return nativeGridInit.call(this, injectedDeps);
  };

  function captureDeps(injectedDeps) { deps = injectedDeps; installSettingsButton(); }
  window.AreaFootprintBlockers?.registerSurface?.('dev-random-ruin-floor', {
    area:MAP_ID,
    enabled:() => !!ruin && floorHeights.size > 0,
    // Shots fired up out of a basin used the flat tile height and stopped at
    // an invisible floor at rim level; this returns the cell's true floor.
    surfaceYAt:(x, z) => { const y = floorHeights.get(`${Math.floor((x - entryPadX) / floorCellSize)},${Math.floor((z - entryPadZ) / floorCellSize)}`); return Number.isFinite(y) ? y : null; },
  });
  const nativeDevInit = DevSpawner.init;
  DevSpawner.init = function (injectedDeps) {
    captureDeps(injectedDeps);
    return nativeDevInit.call(this, injectedDeps);
  };

  function playerSceneObjects() {
    return [deps?.playerMesh, deps?.playerGroundShadow, deps?.toolHolder, deps?.reticleMesh,
      deps?.reticleCircleMesh, deps?.reticleRingMesh, deps?.reticleWavyGroup].filter(Boolean);
  }
  function movePlayerObjectsTo(scene) {
    for (const object of playerSceneObjects()) { detach(object); scene?.add(object); }
  }

  // Resolve only after the transition midpoint has actually applied the scene
  // switch. Reroll callers can then safely start another generation without a
  // stale midpoint callback acting on a later `ruin` instance.
  // Ruin entry loader. The area-preparation reason makes LoadingScreenRuntime pause the world
  // (game.js worldPaused), so neither the place being left nor the ruin simulates while the
  // ruin is generated and its engravings are carved; the settle hide then waits for those atlases
  // (FurniturePatternSurfaces.decorateRuin tracks them in HobunjiLiveLoadingStatus).
  // Multiplayer: worldPaused() ignores loaders once TimeConsensus.shouldGate() (2+ players), so the shared world keeps
  // running behind this screen; see docs/architecture/ruin-tiers-and-jump-shaft.md before relying on the pause.
  function coverRuinEntry(){
    const loader=window.LoadingScreenRuntime;
    const finishTask=window.HobunjiLiveLoadingStatus?.begin?.('ruin generation')||null; // Any settle-gated hide (another caller's included) waits for the build.
    if(!loader?.show)return {loader:null,generation:null,finishTask};
    const holding=loader.coversWorld?.()&&loader.areaPreparationGeneration?.()&&/^(?:npc-area-placement|map-change|world-map-transition)$/.test(loader.getDebug?.().reason||''); // An area loader still in its show phase; one already lifting would expose the world mid-build.
    if(!holding)
      void Promise.resolve(loader.show({reason:'npc-area-placement'})).catch(error=>console.warn('[Random Test Ruin] entry loader',error)); // Area-preparation reason: worldPaused() holds while it covers.
    return {loader,generation:loader.getDebug?.().generation??null,finishTask};
  }
  function releaseRuinEntry(entry,reason){
    if(!entry||entry.released)return;
    entry.released=true;
    entry.finishTask?.(); // Engraving atlases were already tracked by decorateRuin, so the gate never sees a gap.
    if(!entry.loader||entry.generation===null||entry.loader.getDebug?.().generation!==entry.generation)return; // Superseded by a newer loader.
    void Promise.resolve(entry.loader.hide(reason)).catch(()=>{});
  }

  function runSceneTransition(callback) {
    return new Promise((resolve, reject) => {
      let fired = false;
      let fallbackTimer = 0;
      const once = () => {
        if (fired) return;
        fired = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        try { callback(); resolve(); }
        catch (error) { reject(error); }
      };
      fallbackTimer = setTimeout(() => {
        if (!fired) {
          console.warn('[Random Test Ruin] normal scene-transition midpoint did not fire; using dev direct-switch fallback.');
          once();
        }
      }, TRANSITION_FALLBACK_MS);
      try {
        if (typeof deps?.startSceneTransition === 'function') deps.startSceneTransition(once);
        else once();
      } catch (error) {
        console.warn('[Random Test Ruin] scene transition failed; using direct-switch fallback.', error);
        once();
      }
    });
  }

  function removeGeneratorFrame() {
    generatorApi = null;
    generatorFrame?.remove();
    generatorFrame = null;
  }
  async function ensureGeneratorFrame() {
    if (generatorApi && generatorFrame?.isConnected) return generatorApi;
    removeGeneratorFrame();
    const frame = document.createElement('iframe');
    frame.id = 'devRandomRuinGeneratorFrame';
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;left:-10000px;top:-10000px;width:16px;height:16px;opacity:0;pointer-events:none;border:0;z-index:-1';
    frame.src = `tools/debris-ifier/index.html?devRuntime=1&t=${Date.now()}`;
    document.body.appendChild(frame);
    generatorFrame = frame;
    const started = performance.now();
    while (performance.now() - started < GENERATOR_FRAME_TIMEOUT_MS) {
      const api = frame.contentWindow?.DebrisifierV50;
      if (api?.sourceSha256 === SOURCE_SHA) return (generatorApi = api);
      const debug = frame.contentDocument?.getElementById('debug')?.textContent || '';
      if (/FAILED/i.test(debug)) throw new Error(debug);
      await wait(25);
    }
    const child = frame.contentWindow;
    const lateApi = child?.DebrisifierV50; // Used to close the deadline race where V50 becomes ready during the final polling await but before timeout diagnostics are captured.
    if (lateApi?.sourceSha256 === SOURCE_SHA) return (generatorApi = lateApi);
    const scripts = [...(frame.contentDocument?.scripts || [])].map(script => script.src || '[inline]').slice(-12);
    const diagnostics = {
      readyState:frame.contentDocument?.readyState || null,
      apiPresent:!!child?.DebrisifierV50,
      apiSha:child?.DebrisifierV50?.sourceSha256 || null,
      three:!!child?.THREE,
      gltf:!!child?.THREE?.GLTFLoader,
      usedParentThree:child?.__debrisUsedParentThree===true, // Distinguishes the intended local hidden-runtime path from an accidental CDN fallback in mobile/CI reports.
      deps:[...(child?.__debrisDeps || [])],
      bootErrors:[...(child?.__debrisBootErrors || [])],
      debug:(frame.contentDocument?.getElementById('debug')?.textContent || '').slice(-900),
      scripts,
    };
    throw new Error('Timed out loading Debris-ifier V50. '+JSON.stringify(diagnostics));
  }

  function makeTile(walkable) {
    const TileType = gridDeps?.TileType || deps?.TileType || {};
    const CropType = gridDeps?.CropType || deps?.CropType || {};
    return {
      type: walkable ? (TileType.GRASS ?? 'grass') : (TileType.ROCK ?? 'rock'),
      water: 0, crop: CropType.NONE ?? 'none', cropAge: 0, cropReady: false,
      stress: '', variation: 0,
    };
  }

  function floorProjection(meta, options = {}) {
    const worldW = scaledWorldWidth(meta, 8);
    const worldD = scaledWorldDepth(meta, 8);
    const cs = worldCellSize(meta);
    let cols = Math.max(6, Math.ceil(worldW) + entryPadX + PAD * 2);
    let rows = Math.max(6, Math.ceil(worldD) + entryPadZ + PAD * 2);
    const walkable = new Set();
    // The boss sanctum wing (js/dev-random-ruin-sanctum.js) lives east of the
    // V50 layout in the same grid, reached through the ruin's Great Door.
    const sanctum=options.singleRoomTrial?null:requestedRuinType==='hachutu'?window.DevHachutuRuin?.reserve?.(cols,rows)
      :window.DevRandomRuinSanctum?.reserve?.(cols,rows,
        options.compactVestibule&&meta.entrance?.side==='east'?{leftOfX:entryPadX}:{})||null; // Never reserve the endgame boss room inside an east-facing physical shaft.
    if (sanctum) { cols = sanctum.cols; rows = sanctum.rows; for (const key of sanctum.tiles) walkable.add(key); }
    for (const [c0, r0] of (meta.floorCells || [])) {
      const x0 = entryPadX + Number(c0) * cs, x1 = entryPadX + (Number(c0) + 1) * cs - 1e-6;
      const z0 = entryPadZ + Number(r0) * cs, z1 = entryPadZ + (Number(r0) + 1) * cs - 1e-6;
      for (let c = Math.floor(x0); c <= Math.floor(x1); c++)
        for (let r = Math.floor(z0); r <= Math.floor(z1); r++)
          if (c >= 0 && r >= 0 && c < cols && r < rows) walkable.add(`${c},${r}`);
    }
    const floor = [...walkable].map(key => key.split(',').map(Number));
    const grid = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => makeTile(walkable.has(`${c},${r}`))));
    return {cols,rows,floor,grid,walkable,sanctumPlan:sanctum?.plan||null};
  }

  function entranceLocalPoint(meta) {
    const e = meta.entrance;
    if (!e) return { x: 0, z: 0, side: 'south' };
    const cs = worldCellSize(meta);
    const ox = -scaledWorldWidth(meta) / 2;
    const oz = -scaledWorldDepth(meta) / 2;
    if (e.axis === 'x') return { x: Number(e.boundary) * cs + ox, z: Number(e.center) * cs + oz, side: e.side };
    return { x: Number(e.center) * cs + ox, z: Number(e.boundary) * cs + oz, side: e.side };
  }
  function spawnInsideEntrance(meta) {
    const p = entranceLocalPoint(meta);
    const inward = { north:[0,1], south:[0,-1], west:[1,0], east:[-1,0] }[p.side] || [0,1];
    const inset = Math.max(0.7, worldCellSize(meta) * 1.5);
    return { x: entryPadX + scaledWorldWidth(meta) / 2 + p.x + inward[0] * inset,
      z: entryPadZ + scaledWorldDepth(meta) / 2 + p.z + inward[1] * inset };
  }

  function boxFor(object) {
    if (!object) return null;
    object.updateWorldMatrix?.(true, true); object.updateMatrixWorld?.(true);
    const box = new THREE.Box3().setFromObject(object);
    return box.isEmpty() ? null : box;
  }
  function centerFor(object) { return boxFor(object)?.getCenter(new THREE.Vector3()) || new THREE.Vector3(); }
  function boundsFor(object) {
    const b = boxFor(object); return b ? { minX:b.min.x,maxX:b.max.x,minZ:b.min.z,maxZ:b.max.z } : {minX:0,maxX:0,minZ:0,maxZ:0};
  }
  function registerSurface(id, object, priority = 5) {
    DS.registerSurface({ id, scope:SCOPE, bounds:() => boundsFor(object), topY:() => boxFor(object)?.max.y ?? 0,
      enabled:() => object.visible !== false&&!object.userData?.rootGrowthSurfaceSuppressed, priority });
  }
  // A moving dais deck without whatever V50 grounded on it (the goal
  // pedestal/coffin and its brazier): measuring the whole subtree put the
  // walkable top at the pedestal's height, so a lowered dais could not be
  // stepped onto.
  const deckBox = new THREE.Box3(), deckPart = new THREE.Box3();
  function deckBoxFor(platform) {
    platform.updateWorldMatrix(true, true);
    deckBox.makeEmpty();
    const visit = node => {
      if (node !== platform && node.userData?.groundedToMovingPlatform) return;
      if (node.isMesh && node.geometry) {
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        deckPart.copy(node.geometry.boundingBox).applyMatrix4(node.matrixWorld);
        deckBox.union(deckPart);
      }
      for (const child of node.children || []) visit(child);
    };
    visit(platform);
    return deckBox.isEmpty() ? boxFor(platform) : deckBox;
  }
  function registerDaisSurface(id, platform, priority) {
    DS.registerSurface({ id, scope:SCOPE, bounds:() => { const b = deckBoxFor(platform); return b ? { minX:b.min.x,maxX:b.max.x,minZ:b.min.z,maxZ:b.max.z } : {minX:0,maxX:0,minZ:0,maxZ:0}; },
      topY:() => deckBoxFor(platform)?.max.y ?? 0, enabled:() => platform.visible !== false&&!platform.userData?.rootGrowthSurfaceSuppressed, priority });
  }
  // Real floor height per V50 cell (basins, plateaus). Grid tiles stay flat
  // (camera/presentation assume that), so this is published separately for
  // projectile ground hits through AreaFootprintBlockers.surfaceYAt.
  const floorHeights = new Map();
  let floorCellSize = 1;
  function registerFloor(meta) {
    floorHeights.clear();
    floorCellSize = worldCellSize(meta);
    let floorMesh = null;
    ruin.localeRoot.traverse(o => { if (!floorMesh && o.userData?.wallBuilderRecipe === 'wallrecipe2.json') floorMesh = o; });
    if (floorMesh?.isMesh) {
      floorMesh.userData.hobunjiRuinFloorSurface = true; // The shared x-ray classifier uses this registered floor identity even when V50 has no plateau map.
      window.HeldObjectRenderOrder?.markGroundMesh?.(floorMesh, 'interior-floor'); // Immediately registers the mesh in the selective ground depth replay.
    }
    const levels = floorMesh?.userData?.plateauModel?.levelByCell || {};
    const step = Number(floorMesh?.userData?.plateauModel?.stepHeight ?? meta.plateauModel?.stepHeight ?? 0.42);
    const cs = worldCellSize(meta);
    const originX = entryPadX, originZ = entryPadZ;
    const floorKeys = new Set((meta.floorCells || []).map(([c,r]) => `${c},${r}`));
    for (const [c0,r0] of (meta.floorCells || [])) {
      const c=Number(c0), r=Number(r0), key=`${c},${r}`;
      const topY=(Number(meta.floorSurfaceY)||0) + Number(levels[key]||0)*step;
      DS.registerSurface({ id:`devruin-floor-${key}`, scope:SCOPE,
        bounds:{minX:originX+c*cs,maxX:originX+(c+1)*cs,minZ:originZ+r*cs,maxZ:originZ+(r+1)*cs},
        topY, priority:1 });
      floorHeights.set(key, topY);
    }
    for (let c=0;c<(Number(meta.gridCols)||0);c++) for (let r=0;r<(Number(meta.gridRows)||0);r++) {
      if (floorKeys.has(`${c},${r}`)) continue;
      DS.registerPit({ id:`devruin-void-${c},${r}`, scope:SCOPE,
        bounds:{minX:originX+c*cs,maxX:originX+(c+1)*cs,minZ:originZ+r*cs,maxZ:originZ+(r+1)*cs} });
    }
  }

  function discoverRuntimeObjects() {
    ruin.mechanisms = new Map(); ruin.controls = []; ruin.activators = []; ruin.pushBlocks = []; ruin.transitDoors = []; ruin.transitDoorStates = [];
    const walls = []; // V50 wall meshes become boundary tiles instead of broad object AABBs.
    ruin.localeRoot.traverse(object => {
      const d = object.userData || {}, motion = d.previewMotion?.type;
      if (d.mechanismId && ['bridge','bridgeSequence','stoneDoor','movingDais','collapsingStairs'].includes(motion))
        ruin.mechanisms.set(d.mechanismId,{id:d.mechanismId,root:object,type:motion,progress:0,target:0,externalTarget:null}); // externalTarget is reserved for modular composers that must visibly drive an existing V50 mechanism regardless of its original puzzle signal.
      if (d.linkedMechanismId && d.activatorType) {
        ruin.activators.push(object);
        if (d.squarePillarHousing || d.hiddenActivatorMount === 'pillarNiche') {
          object.userData.blockerPurpose = object.userData.blockerPurpose || 'puzzle_target_pillar'; // A projectile target carved into a pillar does not make the pillar intangible.
        }
        if (d.activatorType === 'stackedObelisk' || d.activatorType === 'linkedCubePillars') {
          object.userData.interactive3D = true; // Tower activators are ordinary nearby world interactions, not click-only editor props.
          object.userData.devRuinInteractionType = d.activatorType; // Used by prompt diagnostics / semantic owner resolution.
          object.userData.blockerPurpose = 'puzzle_tower_' + d.activatorType; // Makes their authoritative occupancy source visible in Pixel Probe.
        }
      }
      if (motion === 'pressurePlate') {
        // The base remains above the fully depressed slab on native weighted plates.
        for (const part of [d.pressPlate, object.children?.[0]]) {
          const support = DS.pressurePlateSurface?.(part, { id:'devruin-pressure-plate-'+part?.id, scope:SCOPE });
          if (support) DS.registerSurface(support);
        }
      }
      if (d.pushable && (motion === 'pushPuzzleBlock' || motion === 'elevatorPushBlock')) ruin.pushBlocks.push(object);
      if (d.transitDoor) ruin.transitDoors.push(object);
      if (d.ruinInteriorWall) walls.push(object);
    });
    for (const m of ruin.mechanisms.values()) {
      if (m.type === 'bridge' || m.type === 'bridgeSequence') registerSurface(`devruin-mech-${m.id}`,m.root,10);
      else if (m.type === 'movingDais') registerDaisSurface(`devruin-mech-${m.id}`,m.root.userData.movingDaisPlatform||m.root,12);
      else if (m.type === 'collapsingStairs') for (const tread of (m.root.userData.stairTreads||[])) registerSurface(`devruin-stair-${m.id}-${tread.id}`,tread,12);
    }

    for(const door of ruin.transitDoors){
      const panel=(door.children||[]).find(child=>child?.isMesh&&child.geometry)||door; // Hallway transit doors are authored as a fixed root plus one retracting stone panel.
      panel.geometry?.computeBoundingBox?.();
      const panelHeight=Math.max(.6,Math.abs((panel.geometry?.boundingBox?.max?.y||.95)-(panel.geometry?.boundingBox?.min?.y||-.95))*(Math.abs(Number(panel.scale?.y))||1));
      const state={
        door,panel,open:0,target:0,closedY:Number(panel.position?.y)||0,openY:(Number(panel.position?.y)||0)+panelHeight+.12,
        crossingAxis:null,openingSide:0,openedAt:0,
      }; // Runtime state makes the authored interact-to-open door authoritative for both animation and occupancy.
      door.userData.__devRuinTransitDoorState=state;
      door.userData.interactive3D=true;
      door.userData.devRuinInteractionType='transitDoor';
      const box=boxFor(panel),size=box?.getSize?.(new THREE.Vector3())||new THREE.Vector3(1,1,1),center=centerFor(door);
      state.crossingAxis=size.x<=size.z?'x':'z'; // Thin world axis is the direction a player crosses through the doorway.
      state.center={x:center.x,z:center.z}; // Exposed in mobile/browser diagnostics so closed-door collision and popup range can be verified without devtools.
      state.floorY=Number(box?.min?.y)||0; // Vertical gate proximity uses the real stone-slab base, never another stacked story.
      state.proximityDoor={x:state.center.x,z:state.center.z,y:state.floorY}; // Reused across frame ticks; no per-door temporary objects.
      ruin.transitDoorStates.push(state);
      // No separate DynamicSurfaces blocker here: DevRandomRuinTileOccupancy reads state.open and folds this panel into the ruin's one aggregate gameplay blocker.
      ruin.controls.push({
        kind:'transitDoor',object:door,promptRoot:door,focusBox:box,floorY:state.floorY,range:1.9,touchIcon:'✋',priority:24,claimAction1:true,
        available:()=>!window.RuinRoomSystem?.mounted?.(), // Active room doors open automatically; manual fallback stays usable in standalone V50 previews.
        label:()=>state.target>.5?'Close Hallway Door':'Open Hallway Door',
        onPress:()=>{
          if(window.RuinRoomSystem?.mounted?.())return;
          const opening=state.target<=.5;
          state.target=opening?1:0;
          if(opening){
            const p={x:deps.player.x/deps.TILE,z:deps.player.y/deps.TILE},center=centerFor(door),axis=state.crossingAxis;
            state.openingSide=Math.sign((axis==='x'?p.x-center.x:p.z-center.z))||1;
            state.openedAt=performance.now();
          }
        },
      });
    }

    const linkedMechanismIds=new Set(ruin.activators.map(object=>String(object.userData?.linkedMechanismId||'')).filter(Boolean)); // Distinguishes puzzle-gated mechanisms from simplified manual doors/lifts.
    for(const m of ruin.mechanisms.values()){
      if(m.type==='stoneDoor'){
        const panel=(m.root.children||[]).find(child=>child?.isMesh&&child.geometry)||m.root; // Physical panel only; avoids blocking the whole doorway arch assembly.
        m.root.userData.__devRuinPhysicalDoorBlocker=false; // The shared tile-occupancy blocker is the single collision authority for moving stone doors; progress only changes its door source state.
      }
      const gated=linkedMechanismIds.has(String(m.id))&&!m.root.userData?.runtimePuzzleBypass;
      m.gated=gated; // Door seals: a puzzle-gated door shows locked (red) until its puzzle opens it.
      if(m.type==='movingDais'){
        const platform=m.root.userData?.movingDaisPlatform||m.root;
        // A dais wired to a puzzle (glyphs, braziers, obelisks, cubes, plates)
        // moves only through that puzzle: a direct Raise/Lower prompt let
        // players skip it. Glyph targets are visible now, so the old manual
        // fallback is kept only for daises with no puzzle at all.
        if(gated)continue;
        m.manualFallback=true;
        platform.userData.interactive3D=true;
        platform.userData.devRuinInteractionType='movingDais';
        ruin.controls.push({
          kind:'movingDais',object:platform,promptRoot:platform,range:2.1,touchIcon:'↕',priority:16,claimAction1:true,
          label:()=>{const raised=m.root.userData?.previewMotion?.startsRaised?m.progress<.5:m.progress>.5;return raised?'Lower Stone Platform':'Raise Stone Platform';}, // V50 daises that start raised run activation 1 = lowered.
          onPress:()=>{m.target=m.target>.5?0:1;},
        });
        continue;
      }
      if(gated)continue;
      if(m.type==='stoneDoor'){
        const panel=(m.root.children||[]).find(child=>child?.isMesh&&child.geometry)||m.root; // Capture the closed slab, not the subsequently animated root bounds.
        const focusBox=boxFor(panel);
        m.root.userData.interactive3D=true;
        m.root.userData.devRuinInteractionType='stoneDoor';
        ruin.controls.push({
          kind:'stoneDoor',object:m.root,promptRoot:m.root,focusBox,floorY:focusBox?.min.y,range:1.9,touchIcon:'✋',priority:18,claimAction1:true,
          label:()=>m.lockReason?'Stone Door (Sealed)':m.target>.5?'Close Stone Door':'Open Stone Door',
          onPress:()=>{if(m.lockReason){deps.showToast?.(m.lockReason,false);return;}m.target=m.target>.5?0:1;},
        });
      }
    }

    ruin.localeRoot.traverse(object => {
      if (object.userData?.activatorType !== 'linkedCubePillars' || !object.userData?.interactive3D) return;
      const labels=object.userData.labels||['A','B','C','D'];
      for (const e of object.userData.rotatingSegments||[]) if (e?.segment) {
        e.segment.userData.interactive3D = true; // Each marked cube is its own semantic prompt anchor even though the pair shares one puzzle root.
        e.segment.userData.devRuinInteractionType = 'linkedCubeControl';
        ruin.controls.push({kind:'linkedCube',object:e.segment,promptRoot:e.segment,label:'Rotate Cube '+(labels[e.controlIndex]||e.controlIndex+1),
          available:()=>false, // No walk-up prompt: the cube is turned by shooting it (js/ruin-cube-targets.js).
          rangedHit:()=>{
            if(object.userData.solved)return false; // A stray shot must not scramble a solved pair and shut its door.
            ruin.api.rotateLinkedCube(object,e.controlIndex,1);
            window.RuinInteractionAudio?.mechanism?.(e.segment); // Linked stone control visibly rotates on each accepted hit.
            return true;
          }});
      }
    });
    for (const a of ruin.activators) {
      const type=a.userData.activatorType, m=ruin.mechanisms.get(a.userData.linkedMechanismId);
      if (!m || ['linkedCubePillars','pressurePlate','glyphObelisk'].includes(type)) continue; // Glyphs are solved by shooting their glowing rune markers (js/dev-random-ruin-glyph-circuits.js); a 'DEV Trigger Glyph' prompt on every glyph gave the puzzle away and cluttered the interaction list.
      const topSegment = type === 'stackedObelisk' ? (a.userData?.rotatingSegments||[]).at(-1)?.segment : null; // Places the floating prompt above the cube stack instead of at its floor-level Group origin.
      ruin.controls.push({kind:type,object:a,promptRoot:topSegment||a,range:type==='stackedObelisk'?2.05:CONTROL_RANGE,touchIcon:type==='stackedObelisk'?'↻':'✋',label:type==='stackedObelisk'?'Turn Obelisk':type==='brazier'?'DEV Ignite Brazier':type==='glyphObelisk'?'DEV Trigger Glyph':'Activate '+type,
        onPress:()=>{m.target=m.target>.5?0:1;}});
    }
    ruin.blockPushers = [];
    for (const block of ruin.pushBlocks) {
      if (block.userData?.previewMotion?.type !== 'pushPuzzleBlock') continue; // Elevator blocks retain their height-aware motion-runtime control.
      const route = block.userData.pushPath;
      const step = route?.length > 1 ? Math.hypot(route[1].x-route[0].x, route[1].z-route[0].z) : 0;
      const pusher = {block, localStep:step || localCellSize(ruin.meta)}; // Keeps each push on the generator's validated lattice.
      ruin.blockPushers.push(pusher);
      ruin.controls.push({kind:'pushBlock',object:block,label:'Push Stone Block',range:.36,touchIcon:'✋',
        onPress:()=>pushBlock(pusher,getPushFace(pusher,.36),true)});
    }
    ruin.controls.push({kind:'exit',object:null,label:generationLabel?'Leave the Ruin':'Leave Test Ruin',point:ruin.spawn,onPress:leaveRuin});
    ruin.occupancy = TileOccupancy.create({
      mapId:MAP_ID, scope:SCOPE, cols:ruin.cols, rows:ruin.rows, floorSet:ruin.floorSet,
      grid:ruin.grid, solidType:(gridDeps?.TileType||deps?.TileType||{}).ROCK??'rock', // Stamps generated blockers into the same interior grid ordinary movement/AI/knockback already query.
      walls, solidRoots:[ruin.localeRoot], mechanisms:ruin.mechanisms, transitDoors:ruin.transitDoors,
      activators:ruin.activators, pushBlocks:ruin.pushBlocks,
      getPlayerPosition:() => ({ x:deps.player.x / deps.TILE, z:deps.player.y / deps.TILE }),
    });
    // The pedestal/coffin riding a dais is excluded from the static scan
    // (its ancestors are named as dais parts), so give it its own footprint:
    // it stands on the deck and must not be walked through once up there.
    for (const m of ruin.mechanisms.values()) {
      if (m.type !== 'movingDais') continue;
      for (const child of (m.root.userData?.movingDaisPlatform || m.root).children || []) {
        if (child.userData?.groundedToMovingPlatform) ruin.occupancy.scanSolids(child, 'dais-feature');
      }
    }
  }

  // Lab AND generated wing blocks reuse the native V50 face bracing, smooth sliding and swept collision.
  function registerLabPushBlock(block,worldStep=1) {
    if(!ruin?.occupancy?.registerSlidingPushBlock||!block?.isObject3D)return false;
    if(ruin.pushBlocks.includes(block))return true;
    block.userData ||= {};
    block.userData.previewMotion={type:'pushPuzzleBlock'}; // Selected by both the V50 push controller and dynamic occupancy.
    if(!ruin.occupancy.registerSlidingPushBlock(block))return false;
    ruin.pushBlocks.push(block);
    const pusher={block,worldStep:Math.max(.5,Number(worldStep)||1)}; // Late-built blocks may be under a world-space wing, not the scaled V50 root.
    if(block.userData.broodStep===true)pusher.broodHome={x:block.position.x,z:block.position.z}; // Original local position for the nest-only recovery action.
    ruin.blockPushers.push(pusher);
    const control={kind:'pushBlock',object:block,label:'Push Stone Block',range:.36,touchIcon:'✋',
      onPress:()=>pushBlock(pusher,getPushFace(pusher,.36),true)}; // This specific block owns its push interaction.
    pusher.control=control;
    ruin.controls.push(control);
    return true;
  }

  function unregisterLabPushBlock(block) {
    if(!ruin||!block)return false;
    const index=ruin.blockPushers?.findIndex(pusher=>pusher.block===block)??-1;
    if(index<0)return false;
    const [pusher]=ruin.blockPushers.splice(index,1);
    const controlIndex=ruin.controls.indexOf(pusher.control);
    if(controlIndex>=0)ruin.controls.splice(controlIndex,1);
    const blockIndex=ruin.pushBlocks.indexOf(block);
    if(blockIndex>=0)ruin.pushBlocks.splice(blockIndex,1);
    if(ruin.blockBrace?.pusher===pusher)ruin.blockBrace=null;
    if(ruin.blockSlide?.block===block)ruin.blockSlide=null;
    ruin.occupancy?.unregisterSlidingPushBlock?.(block); // Removal updates the shared V50 collider ledger without destroying other puzzles.
    return true;
  }

  // Explicit nest recovery only; never run collision searches during ordinary movement.
  function resetBroodPushBlocks(blocks) {
    if(!ruin?.occupancy||!Array.isArray(blocks)||blocks.length!==2||blocks[0]===blocks[1])return false;
    if(deps.getCurrentArea?.()!==MAP_ID||ruin.blockSlide||ruin.falling)return false;
    const pushers=blocks.map(block=>ruin.blockPushers.find(p=>p.block===block&&p.broodHome)); // Only registered Skeeri stones may reset.
    if(pushers.some(p=>!p||!p.block.parent)||pushers[0].block.parent!==pushers[1].block.parent)return false; // Never combine stones from different brood rooms.
    const player=deps.player;
    if(player.climbing||player.onClimbSurface||player._freeJump?.phase==='air'||player.dodging||player.lunging||player.knockbackT>0)return false;
    const px=player.x/deps.TILE,pz=player.y/deps.TILE,py=ruin.supportY;
    if(![px,pz,py].every(Number.isFinite))return false;
    const prior=pushers.map(({block})=>({x:block.position.x,z:block.position.z})); // Rollback keeps both stones unchanged if either home is obstructed.
    const move=(p,position)=>{p.block.position.x=position.x;p.block.position.z=position.z;p.block.updateMatrixWorld?.(true);};
    let valid=false;
    try {
      // Move both provisionally so one stone's old position cannot falsely obstruct the other's home.
      pushers.forEach(p=>move(p,p.broodHome));
      valid=pushers.every(({block})=>{
        const box=ruin.occupancy.pushBlockBox(block);
        if(!box)return false;
        const x=(box.min.x+box.max.x)/2,z=(box.min.z+box.max.z)/2,y=box.min.y,height=box.max.y-y;
        const radius=Math.max(.02,Math.max(box.max.x-box.min.x,box.max.z-box.min.z)/2-.035);
        // Never place a stone over, underneath, or through the player.
        if(px+PLAYER_RADIUS>box.min.x&&px-PLAYER_RADIUS<box.max.x&&pz+PLAYER_RADIUS>box.min.z&&pz-PLAYER_RADIUS<box.max.z
          &&py+SHAFT_BODY_HEIGHT>=y&&py<=box.max.y+.18)return false;
        const supported=[[0,0],[-radius,-radius],[-radius,radius],[radius,-radius],[radius,radius]]
          .every(([dx,dz])=>DS.sampleSupport(x+dx,z+dz,{minY:y-.13,maxY:y+.13}));
        const options={radius,actorHeight:height,y,worldY:y+.1,ignoreRuinSource:block.userData.__devRuinOccupancySource}; // Same ignore-self contract as normal pushing.
        // Check the native sliding-block ledger explicitly: upper wings can extend outside the entrance grid's broad-phase bounds.
        return supported&&!ruin.occupancy.blocksAt?.(x,z,radius,options)&&!DS.blockerAt(x,z,options)
          &&!shaftVoxelBlocksAt(x,z,radius,y+.055,y+Math.max(height,SHAFT_BODY_HEIGHT));
      });
    } finally {
      if(!valid)pushers.forEach((p,i)=>move(p,prior[i]));
    }
    if(!valid){deps.showToast?.('The nest stones cannot reset while their starting spaces are blocked.',false);return false;}
    if(pushers.some(p=>ruin.blockBrace?.pusher===p))ruin.blockBrace=null;
    window.RuinInteractionAudio?.activator?.(blocks[0]);
    deps.showToast?.('Nest stones reset.',true);
    return true;
  }

  function getPushFace(pusher, reach) {
    const box = ruin.occupancy?.pushBlockBox(pusher.block);
    if (!box || pusher.block.userData?.findBlocksAvailable===false || pusher.block.userData?.findBlocksFalling || Math.abs(ruin.supportY - box.min.y) > .3) return null;
    const x = (box.min.x+box.max.x)/2, z = (box.min.z+box.max.z)/2; // World-space center for facing and sweep.
    const halfX = (box.max.x-box.min.x)/2, halfZ = (box.max.z-box.min.z)/2;
    const dx = x-deps.player.x/deps.TILE, dz = z-deps.player.y/deps.TILE;
    const gapX = Math.abs(dx)-halfX, gapZ = Math.abs(dz)-halfZ;
    const alongX = gapX > gapZ;
    const gap = alongX ? gapX : gapZ;
    // The square's corners are for walking around. Only a face can take a push.
    if (gap < .04 || gap > reach || (alongX ? Math.abs(dz)>halfZ*.74 : Math.abs(dx)>halfX*.74)) return null;
    return {x,z,halfX,halfZ,y:box.min.y,height:box.max.y-box.min.y,gap,
      sx:alongX?Math.sign(dx):0,sz:alongX?0:Math.sign(dz)};
  }

  function pushBlock(pusher, face, manual = false) {
    if (ruin.blockSlide || !face) return false;
    const {block,localStep} = pusher;
    const worldStep = pusher.worldStep??localStep*RUIN_TILE_SCALE;
    const broodBounds=block.userData?.broodPushBounds; // Only nest stones need a permanent player-width approach behind each wall-facing side.
    if(broodBounds){
      const endX=face.x+face.sx*worldStep,endZ=face.z+face.sz*worldStep;
      if(endX<broodBounds.minX-1e-5||endX>broodBounds.maxX+1e-5||endZ<broodBounds.minZ-1e-5||endZ>broodBounds.maxZ+1e-5){
        if(manual)deps.showToast?.('Leave room to push the nest stone back from the wall.',false);
        return false;
      }
    }
    const radius = Math.max(.02,Math.max(face.halfX,face.halfZ)-.035); // Small clearance keeps a V50 cube from scraping the walls of a one-cell route.
    const options = {radius, actorHeight:face.height, y:face.y, worldY:face.y+.1,
      ignoreRuinSource:block.userData.__devRuinOccupancySource};
    const probes = Math.ceil(worldStep/.18); // Sweep the entire footprint, including obstacles between grid stops.
    for (let i=1;i<=probes;i++) {
      const x=face.x+face.sx*worldStep*i/probes, z=face.z+face.sz*worldStep*i/probes;
      const supported = [[0,0],[-radius,-radius],[-radius,radius],[radius,-radius],[radius,radius]]
        .every(([dx,dz])=>DS.sampleSupport(x+dx,z+dz,{minY:face.y-.13,maxY:face.y+.13}));
      const floorY=Number(block.userData?.findBlocksFloorY); // The elevated block may drop only onto actual main-floor support, never into a void or through the ruin wall.
      const mayFall=block.userData?.findBlocksCanDrop===true && Number.isFinite(floorY) && face.y>floorY+.5
        && [[0,0],[-radius,-radius],[-radius,radius],[radius,-radius],[radius,radius]]
          .every(([dx,dz])=>DS.sampleSupport(x+dx,z+dz,{minY:floorY-.13,maxY:floorY+.13,pad:0}));
      if ((!supported&&!mayFall) || DS.blockerAt(x,z,options) || (block.userData?.broodStep===true&&shaftVoxelBlocksAt(x,z,radius,face.y+.055,face.y+Math.max(face.height,SHAFT_BODY_HEIGHT)))) {
        if (manual) deps.showToast?.('The stone block cannot move that way.',false);
        return false;
      }
    }
    // Convert the requested world displacement to the actual parent-local coordinate frame.
    const move=pusher.worldStep!=null&&block.parent?.worldToLocal
      ? block.parent.worldToLocal(new THREE.Vector3(face.x+face.sx*worldStep,face.y,face.z+face.sz*worldStep))
        .sub(block.parent.worldToLocal(new THREE.Vector3(face.x,face.y,face.z))) : null;
    ruin.blockSlide={block,x:block.position.x,z:block.position.z,dx:move?move.x:face.sx*localStep,dz:move?move.z:face.sz*localStep,elapsed:0};
    window.RuinInteractionAudio?.activator?.(block); // A successful physical push sounds once, never while bracing against blocked stone.
    ruin.blockBrace=null;
    return true;
  }

  function updateBlockPushing(dt) {
    const slide=ruin.blockSlide;
    if (slide) {
      slide.elapsed+=dt;
      const t=Math.min(1,slide.elapsed/BLOCK_PUSH_SLIDE_S);
      const blend=t*t*(3-2*t); // Ease into and out of the push, then land exactly on the lattice.
      slide.block.position.x=slide.x+slide.dx*blend;
      slide.block.position.z=slide.z+slide.dz*blend;
      slide.block.updateMatrixWorld?.(true);
      if (t===1) ruin.blockSlide=null;
      return;
    }
    const player=deps.player;
    const strength=Math.hypot(player.inputX||0,player.inputY||0); // The game's camera-resolved keyboard, controller and touch intent.
    if (!ruin.blockPushers?.length || strength<.25 || player.inputStrength<.25 || player.prone ||
        player.dodging || player.lunging || player.knockbackT>0 || player.climbing || player.onClimbSurface ||
        ruin.falling || window.CharacterActionLocks?.isLocked?.('player','movement') ||
        window.DevRandomRuinSimplePuzzles?.ownsPlayerMotion?.() ||
        document.getElementById('menuPanel')?.classList.contains('open') || puzzleLabMenu?.panel.hidden===false) {
      ruin.blockBrace=null;
      return;
    }
    let contact=null;
    for (const pusher of ruin.blockPushers) {
      const face=getPushFace(pusher,.29);
      if (!face || (face.sx*player.inputX+face.sz*player.inputY)/strength<.85) continue;
      if (!contact || face.gap<contact.face.gap) contact={pusher,face};
    }
    if (!contact) {ruin.blockBrace=null;return;}
    const {pusher,face}=contact;
    let brace=ruin.blockBrace;
    if (brace?.pusher!==pusher || brace.sx!==face.sx || brace.sz!==face.sz)
      brace=ruin.blockBrace={pusher,sx:face.sx,sz:face.sz,elapsed:0};
    brace.elapsed+=dt;
    if (brace.elapsed>=BLOCK_PUSH_HOLD_S) {
      brace.elapsed=0;
      pushBlock(pusher,face);
    }
  }

  function isLitMaterial(material) {
    return !!material && (material.lights === true || material.isMeshLambertMaterial || material.isMeshPhongMaterial || material.isMeshToonMaterial || material.isMeshStandardMaterial || material.isMeshPhysicalMaterial); // Covers every ordinary Three light-reactive material V50 can hand back.
  }

  function materialTextureIdentity(material) {
    const map=material?.map;
    return [
      map?.name,
      map?.image?.currentSrc,
      map?.image?.src,
      map?.source?.data?.currentSrc,
      map?.source?.data?.src,
    ].filter(Boolean).join(' ').toLowerCase(); // Identifies V50's pre-tinted carved_smooth stone even after its texture was cloned/processed.
  }

  function isLegacyV50StoneMaterial(material, sharedStoneMaterial) {
    if(!material)return false;
    if(material===sharedStoneMaterial)return true;
    if(materialTextureIdentity(material).includes('fill_b08d57'))return false;
    if(materialTextureIdentity(material).includes('carved_smooth'))return true;
    return material.color?.isColor && material.color.getHex?.()===0x545039; // V50's authored RUIN_STONE_FILL fallback when the texture identity is unavailable.
  }

  function makeUnlitMaterial(source, label) {
    if(!source||!isLitMaterial(source))return source;
    const spritePngSurface=window.HobunjiSpritePngSurface||window.HobunjiPngPlaneUnlit; // Same canonical unlit PNG factory NaturalSurfaceMaterials/cliffs use.
    const overrides={
      color:source.color?.isColor?new THREE.Color(source.color.getHex()):new THREE.Color(0xffffff),
      side:source.side??THREE.FrontSide,
      transparent:source.transparent===true,
      opacity:Number.isFinite(Number(source.opacity))?Number(source.opacity):1,
      alphaTest:Number.isFinite(Number(source.alphaTest))?Number(source.alphaTest):0,
      depthTest:source.depthTest!==false,
      depthWrite:source.depthWrite!==false,
      vertexColors:source.vertexColors===true,
      alphaMap:source.alphaMap||null,
      polygonOffset:!!source.polygonOffset,
      polygonOffsetFactor:Number(source.polygonOffsetFactor)||0,
      polygonOffsetUnits:Number(source.polygonOffsetUnits)||0,
    };
    const material=typeof spritePngSurface?.makeMaterial==='function'
      ? spritePngSurface.makeMaterial(THREE,source.map||null,label,overrides)
      : new THREE.MeshBasicMaterial({map:source.map||null,...overrides});
    material.name=label;
    material.userData=Object.assign({},source.userData,material.userData,{devRandomRuinUnlitMaterial:true,naturalSurfaceLightModel:'character-png-unlit'});
    return material;
  }

  function applyUnlitRuinMaterials(root) {
    const natural=window.NaturalSurfaceMaterials; // Stone uses the exact unfilled authored brazier/door PNG through the shared furniture material factory.
    if(!root?.traverse)return {stoneMeshes:0,convertedMaterials:0,remainingLitMaterials:0,legacyStoneMaterials:0,totalMeshes:0};
    let sourceStoneMaterial=null;
    root.traverse(object=>{if(sourceStoneMaterial||!object?.isMesh||!object.userData?.ruinInteriorWall)return;sourceStoneMaterial=Array.isArray(object.material)?object.material[0]:object.material;});

    let stoneMeshes=0,convertedMaterials=0,totalMeshes=0;
    const materialAliases=new WeakMap(); // Maps each V50 mesh's original decal materials to its final render materials, including stone and mixed-material walls.
    const wholeStoneConverted=new WeakSet(); // Tracks only conversions performed in THIS pass; V50 preview roots retain userData across rerolls.
    const rememberMaterial=(mesh,source,target)=>{
      if(!source||!target||source===target)return;
      let aliases=materialAliases.get(mesh);
      if(!aliases){aliases=new Map();materialAliases.set(mesh,aliases);}
      aliases.set(source,target);
    };
    if(typeof natural?.naturalizeMesh==='function'){
      root.traverse(object=>{
        if(!object?.isMesh)return;
        const materials=Array.isArray(object.material)?object.material:[object.material];
        if(!materials.length||!materials.every(material=>isLegacyV50StoneMaterial(material,sourceStoneMaterial)))return;
        const stone=window.ProceduralFurniture.makePartMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#7a746b'});
        object.material=stone;wholeStoneConverted.add(object);
        for(const original of materials)rememberMaterial(object,original,stone); // The decoration pass still names the original V50 surface material.
        window.HobunjiSurfaceStretchUV?.mapMesh?.(object,{label:'ruin-stone',maxPatchWorldSize:6});
        object.userData=Object.assign({},object.userData,{devRandomRuinDenMaterial:true,devRandomRuinStoneMaterial:true,devRandomRuinUnlitMaterial:true});
        stoneMeshes++;
      });
    }

    const replaced=new Map(); // Original V50 material -> its unlit replacement, so userData.decalMaterials keeps pointing at what actually renders.
    root.traverse(object=>{
      if(!object?.isMesh)return;
      totalMeshes++;
      const list=Array.isArray(object.material)?object.material:[object.material];
      const next=list.map((material,index)=>{
        if(isLegacyV50StoneMaterial(material,sourceStoneMaterial) && typeof natural?.naturalizeMesh==='function' && !wholeStoneConverted.has(object)) {
          object.userData.devRandomRuinStoneMaterial=true;
          return window.ProceduralFurniture.makePartMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#7a746b'});
        }
        if(!isLitMaterial(material))return material;
        convertedMaterials++;
        if(replaced.has(material))return replaced.get(material);
        const unlit=makeUnlitMaterial(material,`dev_random_ruin_unlit_${object.name||'mesh'}_${index}`);
        replaced.set(material,unlit);
        return unlit;
      });
      if(Array.isArray(object.material))object.material=next;
      else if(next[0])object.material=next[0];
      list.forEach((material,index)=>rememberMaterial(object,material,next[index])); // Catch mixed stone/non-stone material arrays that skip the initial whole-mesh conversion.
      if(next.some(material=>material?.userData?.devRandomRuinUnlitMaterial||material?.userData?.naturalSurfaceUnlit))object.userData=Object.assign({},object.userData,{devRandomRuinUnlitMaterial:true});
      object.castShadow=false; object.receiveShadow=false; // There are deliberately no real light/shadow semantics in this test scene.
    });

    const wallMaterials=new Map(); // Reused by V50 vertical walls only, so shared roof/floor material culling remains unchanged.
    const twoSidedWallMaterial=source=>{
      if(!source?.clone)return source;
      if(!wallMaterials.has(source)){
        const wall=window.RuinWallFaces?.visibleWallMaterial?.(THREE,source)||source.clone();
        wall.side=THREE.DoubleSide;wall.needsUpdate=true;
        wallMaterials.set(source,wall);
      }
      return wallMaterials.get(source);
    };
    root.traverse(object=>{ // Ground vestibule and independently generated upper V50 stories share this material-isolation path.
      if(!object?.isMesh||!object.userData?.ruinInteriorWall)return;
      object.material=Array.isArray(object.material)
        ?object.material.map(twoSidedWallMaterial):twoSidedWallMaterial(object.material);
    });

    root.traverse(node=>{ // Engraved walls must keep pointing to their real material after both unlit and wall-only conversion.
      const list=node.userData?.decalMaterials;
      if(Array.isArray(list))node.userData.decalMaterials=list.map(material=>{
        const aliases=materialAliases.get(node);
        let converted=aliases?.get(material)||replaced.get(material)||material;
        for(let i=0;i<3&&aliases?.has(converted);i++)converted=aliases.get(converted); // Follow an intermediate stone/unlit replacement without another scene traversal.
        return node.userData?.ruinInteriorWall?(wallMaterials.get(converted)||converted):converted;
      });
    });
    window.DevRandomRuinFurniturePieces?.hidePlaceholderItems?.(root); // V50's gold treasure-diamond placeholders (a letter on a diamond) are never real loot; hidden, not removed, because the sanctum finds pedestals through them.
    window.DevRandomRuinDoorSlabs?.normalize?.(root); // V50 door slabs stop 0.45 above the floor; stretch them down to it (js/dev-random-ruin-door-slabs.js).
    window.DevRandomRuinCubePillars?.normalize?.(root,{tileScale:RUIN_TILE_SCALE}); // V50's linked cube pairs: arch-aware spacing, true cubes, distinct icon faces (js/dev-random-ruin-cube-pillars.js).

    let remainingLitMaterials=0,legacyStoneMaterials=0;
    root.traverse(object=>{
      if(!object?.isMesh)return;
      // V50 creates instance batches in the generator, bypassing WallBuilder's game-side bounds registration.
      // The compatibility renderer otherwise bounds the entire brick floor by one brick at the origin.
      // Register after UV/material conversion, once per transferred root (including native upper stories).
      if(object.isInstancedMesh){
        const bounds=window.InstancedMeshBounds; // Shared renderer/replay bounds; native Three culls without a second camera-pass registry.
        if(bounds?.tag){
          bounds.tag(object,{track:false});
          bounds.localSphere?.(object); // Prime static instance bounds during generation, not on the first gameplay render.
        }else object.frustumCulled=false; // Never fall back to the unsafe single-brick bound.
      }
      for(const material of (Array.isArray(object.material)?object.material:[object.material])){
        if(isLitMaterial(material))remainingLitMaterials++;
        if(isLegacyV50StoneMaterial(material,sourceStoneMaterial) && !object.userData?.devRandomRuinStoneMaterial)legacyStoneMaterials++;
      }
    });
    return {stoneMeshes,convertedMaterials,remainingLitMaterials,legacyStoneMaterials,totalMeshes};
  }

  function buildTexturedCeiling(meta) {
    const walkableCells=Array.isArray(meta?.floorCells)?meta.floorCells:[]; // Hallways and ordinary traversable surfaces.
    const ceilingCells=new Map(); // Includes the full room footprint, even above sunken elevator/basin openings without walkable floor cells.
    for(const pair of walkableCells)if(Array.isArray(pair)&&pair.length>=2&&Number.isFinite(Number(pair[0]))&&Number.isFinite(Number(pair[1])))ceilingCells.set(Number(pair[0])+','+Number(pair[1]),[Number(pair[0]),Number(pair[1])]);
    for(const room of meta?.rooms||[]) {
      const col=Number(room.col),row=Number(room.row),w=Math.floor(Number(room.w)),h=Math.floor(Number(room.h));
      if(![col,row,w,h].every(Number.isFinite)||w<1||h<1||w>128||h>128)continue;
      for(let dx=0;dx<w;dx++)for(let dz=0;dz<h;dz++)ceilingCells.set((col+dx)+','+(row+dz),[col+dx,row+dz]);
    }
    const cells=ceilingCells.values(); // A single ceiling mesh, not separate floating patches above each target.
    if(!ceilingCells.size)return null;
    const cs=worldCellSize(meta); // Converts V50's half-cell layout into the same 2x game-world scale used by the floor and walls.
    const ceilingY=(Number(meta.floorSurfaceY)||0)+(Number(meta.wallHeight)||3); // Shared wall-top datum; sunken rooms keep the same structural ceiling height and longer support pillars.
    const positions=[]; // Downward-wound cell quads make the ceiling visible from inside but invisible from the overhead camera.
    const indices=[];
    for(const [c0,r0] of cells){
      const col=Number(c0),row=Number(r0),base=positions.length/3;
      const minX=entryPadX+col*cs,maxX=minX+cs,minZ=entryPadZ+row*cs,maxZ=minZ+cs;
      positions.push(minX,ceilingY,minZ, maxX,ceilingY,minZ, maxX,ceilingY,maxZ, minX,ceilingY,maxZ);
      indices.push(base,base+1,base+2, base,base+2,base+3);
    }
    const geometry=new THREE.BufferGeometry(); // One mesh keeps hundreds of ceiling cells inexpensive while NaturalSurfaceMaterials supplies the connected stone UV treatment.
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const fallback=new THREE.MeshBasicMaterial({color:0x808080,side:THREE.FrontSide}); // Remains unlit even if the optional natural-surface stack is unavailable.
    const mesh=new THREE.Mesh(geometry,fallback);
    mesh.name='dev_random_ruin_textured_ceiling';
    mesh.userData.devRandomRuinCeiling=true;
    mesh.userData.devRandomRuinCeilingCells=ceilingCells.size;
    mesh.userData.devRandomRuinCeilingY=ceilingY;
    mesh.material=window.ProceduralFurniture.makePartMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#7a746b'});
    window.HobunjiSurfaceStretchUV?.mapMesh?.(mesh,{label:'ruin-ceiling',maxPatchWorldSize:6});
    if(Array.isArray(mesh.material))mesh.material=mesh.material.map(material=>material?.clone?.()||material);
    else if(mesh.material?.clone)mesh.material=mesh.material.clone(); // NaturalSurfaceMaterials caches cliff materials; isolate this ceiling before changing culling so ordinary cliffs stay untouched.
    for(const material of (Array.isArray(mesh.material)?mesh.material:[mesh.material])){
      if(!material)continue;
      material.side=THREE.FrontSide; // The geometry normals face downward, so the roof does not occlude the third-person camera when viewed from above.
      material.needsUpdate=true;
    }
    mesh.castShadow=false;
    mesh.receiveShadow=false;
    return mesh;
  }

  function makeMapRecord(seed, generated, roots, meta, options = {}) {
    const projected=floorProjection(meta,options),scene=new THREE.Scene();
    // Like cliffs and other authored PNG surfaces, Random Test Ruin geometry is
    // intentionally unlit. Darkness is exclusively the shared 2D overlay below,
    // so removing that overlay really does reveal the untouched material art.
    scene.name=MAP_ID; scene.background=new THREE.Color(0x2a1a0a);
    // Scale only the horizontal plane: V50's half-unit cell becomes one full game-world unit while floor/elevation heights stay authored.
    roots.localeRoot.scale.x*=RUIN_TILE_SCALE; roots.localeRoot.scale.z*=RUIN_TILE_SCALE;
    roots.localeRoot.position.set(entryPadX+scaledWorldWidth(meta)/2,0,entryPadZ+scaledWorldDepth(meta)/2);
    const materialStats=applyUnlitRuinMaterials(roots.localeRoot); // Stone uses the authored furniture PNG; remaining V50 lit materials use the canonical unlit factory.
    roots.localeRoot.name=`dev_v50_ruin_${seed}`; scene.add(roots.localeRoot);
    const ceilingMesh=buildTexturedCeiling(meta); // Gives the rope mounts and support pillars a real visible stone ceiling at the exact wall-top datum they already target.
    if(ceilingMesh)scene.add(ceilingMesh);
    if(ceilingMesh)roots.localeRoot.userData.ruinCeilingClosure=window.DevRandomRuinWallPlanes?.closeUnderCeiling?.(roots.localeRoot,ceilingMesh.userData.devRandomRuinCeilingY,meta)||null; // Omitted/short "ruined" V50 walls and open arch tops left void under the roof.
    roots.particleRoot.scale.x*=RUIN_TILE_SCALE;roots.particleRoot.scale.z*=RUIN_TILE_SCALE;
    roots.particleRoot.position.set(roots.localeRoot.position.x,0,roots.localeRoot.position.z); // Snapshotted V50 sprites are in the original 2D world coordinate system and need the same horizontal projection as stone meshes.
    scene.add(roots.particleRoot);

    const spawn=spawnInsideEntrance(meta);
    const exitTile=[clamp(Math.floor(spawn.x),0,projected.cols-1),clamp(Math.floor(spawn.z),0,projected.rows-1)];
    const mapData={schema:'hobunji_building_interior.v1',id:MAP_ID,name:generationLabel||`Random Test Ruin #${seed}`,cols:projected.cols,rows:projected.rows,
      floor:projected.floor,colliders:[],furniture:[],vendorZones:[],exits:[{id:'exit_dev_random_ruin',label:generationLabel?'Leave the Ruin':'Leave Test Ruin',tiles:[exitTile],targetMap:'',spawnCol:0,spawnRow:0}],
      wallStyle:'cavern', // Opts the session ruin into the game's existing combat-interior path so mobile receives Fire/Ammo/Potions and combat/reticle updates exactly like a den.
      devSessionOnly:true,devSeed:seed,devRuinTileScale:RUIN_TILE_SCALE,sourceGenerator:'HobunjiDebrisifierV50'};
    const occlusionMeshes=[]; // Normal map_i_* camera boom reads this array from _buildingScenes; generated walls must participate exactly like authored den/shop walls.
    roots.localeRoot.traverse(mesh=>{if(isCameraStructural(mesh,roots.localeRoot))occlusionMeshes.push(mesh);});
    if(ceilingMesh)occlusionMeshes.push(ceilingMesh); // Rays from inside hit the roof's inward face.
    return {scene,grid:projected.grid,cols:projected.cols,rows:projected.rows,mapData,wallStyle:'cavern',sanctumPlan:projected.sanctumPlan,floorSet:projected.walkable,exits:mapData.exits,spawn,localeRoot:roots.localeRoot,particleRoot:roots.particleRoot,ceilingMesh,occlusionMeshes,ceilingCellCount:Number(ceilingMesh?.userData?.devRandomRuinCeilingCells)||0,ceilingY:Number(ceilingMesh?.userData?.devRandomRuinCeilingY)||null,denMaterialMeshCount:materialStats.stoneMeshes,unlitConvertedMaterialCount:materialStats.convertedMaterials,remainingLitMaterialCount:materialStats.remainingLitMaterials,legacyStoneMaterialCount:materialStats.legacyStoneMaterials,totalRuinMeshCount:materialStats.totalMeshes};
  }

  // opts.site: a wilderness ruin site (js/ruin-sites.js) is generating this
  // ruin for ordinary play, so Dev Mode is not required; opts.returnAnchor is
  // where the entrance exit puts the player back.
  let stoneAgeDependencies=null; // Single-flight lazy loader; normal Harlyao ruins never install additional stone-surface hooks.
  async function ensureStoneAgeSceneryDependencies(){
    if(window.NaturalSurfaceMaterials?.naturalizeMesh&&window.HobunjiSurfaceStretchUV?.mapMesh)return;
    if(!stoneAgeDependencies)stoneAgeDependencies=(async()=>{
      const libraries=[ // Shared preview versions; preserve ordering so the UV patch can wrap the natural material factory.
        ['config/natural-surface-materials.js?v=20261027h1fb8ced',()=>!!window.NaturalSurfaceMaterialConfig],
        ['js/natural-surface-materials.js?v=20261225h230988e',()=>!!window.NaturalSurfaceMaterials?.naturalizeMesh],
        ['js/surface-stretch-uv-furniture.js?v=20261212h8513859',()=>!!window.HobunjiSurfaceStretchUV?.mapMesh],
      ];
      for(const [path,ready] of libraries){
        if(ready())continue;
        await new Promise((resolve,reject)=>{
          const element=document.createElement('script'); // Loaded only for this opt-in ruin, keeping default worlds free of extra surface hooks.
          const timeout=setTimeout(()=>{element.remove();reject(new Error('Timed out loading '+path));},30000);
          element.src=new URL(path,document.baseURI).href;
          element.onload=()=>{clearTimeout(timeout);ready()?resolve():reject(new Error('Stone surface module did not initialize: '+path));};
          element.onerror=()=>{clearTimeout(timeout);element.remove();reject(new Error('Stone surface module unavailable: '+path));};
          document.head.appendChild(element);
        });
      }
    })().catch(error=>{stoneAgeDependencies=null;throw error;});
    await stoneAgeDependencies;
  }

  async function prepareStoneAgeScenery(owner){
    await ensureStoneAgeSceneryDependencies(); // The real game does not normally load author-only natural stone UV tools.
    const builder=window.StoneAgeRuinScenery; // Shared with the preview: authored rock walls/pillars, quarter-scale wilderness floor, Temple cover.
    if(!builder?.buildRoom||!builder?.prepareCover)throw new Error('Stone Age ruin scenery module is unavailable.');
    owner.stoneAgeAbort=new AbortController(); // Cancels Temple downloads and long vegetation builds when a generation is replaced.
    const signal=owner.stoneAgeAbort.signal;
    const response=await fetch(new URL('config/pieces/temple.json',document.baseURI),{signal});
    if(!response.ok)throw new Error('Temple vegetation settings HTTP '+response.status);
    const temple=await response.json();
    const layers=temple.surfaceGrowth?.filter(item=>item.kind==='roots'||item.kind==='vines'); // Reuse actual Life Temple authoring rather than approximating its foliage.
    if(!layers?.some(item=>item.kind==='roots')||!layers.some(item=>item.kind==='vines'))throw new Error('Temple roots and vines are required for a Stone Age ruin.');
    if(ruin!==owner||signal.aborted)throw Object.assign(new Error('Stone Age ruin build cancelled.'),{name:'AbortError'});
    const scenery=builder.buildRoom({root:owner.localeRoot,meta:owner.meta,seed:owner.sourceSeed,roughness:.3,color:'#363733',floorHeights,extraRock:owner.hachutu?/ladder|plateau_risers/i:null}); // The existing collision/support map owns every cell's elevation and missing-floor footprint.
    owner.stoneAgeScenery=scenery; // Cleanup owns all original visibility, stone buffers, cloned materials and prepared root/vine geometry.
    const button=document.getElementById('devRandomTestRuinBtn');
    const cover=await builder.prepareCover({room:scenery.room,templeRecipes:layers,rootColor:'#24211d',signal,
      onProgress:step=>{if(ruin===owner&&button)button.textContent='Growing '+step.part+' '+step.layer+'/'+step.layers+'…';}});
    scenery.cover=cover;
    if(ruin!==owner||signal.aborted)throw Object.assign(new Error('Stone Age ruin build cancelled.'),{name:'AbortError'});
    cover.attach();scenery.activate();
    // The native geometry remains authoritative for navigation and puzzle collision, but only the visible roughened walls occlude the camera.
    const occlusion=owner.occlusionMeshes; // This is the same mutable array referenced by the registered building scene.
    const replaced=new Set(scenery.nativeMeshes.map(item=>item.mesh)); // Remove visually suppressed V50 walls, but keep protected native puzzle objects.
    for(let i=occlusion.length-1;i>=0;i--)if(replaced.has(occlusion[i]))occlusion.splice(i,1);
    scenery.room.model.traverse(mesh=>{if(mesh.isMesh&&mesh.userData?.ruinPreviewRole==='wall')occlusion.push(mesh);});
    owner.stoneAge=true;
    owner.stoneAgeStats={pieceSet:'stoneAge',rooms:owner.meta?.rooms?.length||0,walls:scenery.room.walls,pillars:scenery.room.pillars,props:scenery.room.props,
      floorStones:scenery.room.floorStones,floorTileScale:scenery.room.floorLayout?.scale||scenery.room.floorStats?.featureScale||.25,
      floorTileCopies:scenery.room.floorLayout?.offsets.length||1,maskedFloorCells:scenery.room.floorStats?.floorCells||0,
      floorLevels:scenery.room.floorStats?.levelCount||1,floorVoids:scenery.room.floorStats?.voidCells||0,
      floorBuildMs:scenery.room.floorBuildMs, // On-device measurement of the optimized geometry and texture build.
      cover:cover.stats}; // On-device debug badge exposes actual geometry and decorative cover counts.
  }

  async function prepareRootMechanisms(owner,options={}){
    if(!window.LiveRootMechanisms||!owner.api.captureRootMechanismKeyframes)throw new Error('Root mechanism runtime is unavailable.');
    owner.rootGrowthAbort=new AbortController();owner.rootGrowthBindings=[];
    const entries=[...owner.mechanisms.values()].map(mechanism=>({id:mechanism.id,type:mechanism.type,source:mechanism.root}));
    for(const state of owner.transitDoorStates)entries.push({id:'transit-'+state.door.id,type:'transitDoor',source:state.door,applyPose:progress=>{const eased=progress*progress*(3-2*progress);state.panel.position.y=state.closedY+(state.openY-state.closedY)*eased;}});
    const {maxBindings,floorSize,...growthOptions}=options; // Budget knobs are not recipe fields.
    if(Number.isFinite(maxBindings)&&entries.length>maxBindings){ // Bounded builds keep only the mechanisms nearest the arrival point.
      const spawn=owner.spawn||{x:0,z:0},reach=entry=>{const box=new THREE.Box3().setFromObject(entry.source),c=box.getCenter(new THREE.Vector3());return Math.hypot(c.x-spawn.x,c.z-spawn.z);};
      entries.sort((a,b)=>reach(a)-reach(b));entries.length=maxBindings;
    }
    for(const entry of entries){
      if(ruin!==owner)throw Object.assign(new Error('Rooted ruin build cancelled.'),{name:'AbortError'});
      const specification=owner.api.captureRootMechanismKeyframes(entry.source,{applyPose:entry.applyPose}),anchor=specification.anchor;
      const closedBounds=new THREE.Box3().setFromObject(entry.source),cellKey=Math.floor((anchor.x-entryPadX)/floorCellSize)+','+Math.floor((anchor.z-entryPadZ)/floorCellSize);
      let groundY=floorHeights.get(cellKey);
      if(!Number.isFinite(groundY)){let nearest=Infinity;groundY=Number(owner.meta?.floorSurfaceY)||0;for(const [key,height] of floorHeights){const [col,row]=key.split(',').map(Number),distance=(entryPadX+(col+.5)*floorCellSize-anchor.x)**2+(entryPadZ+(row+.5)*floorCellSize-anchor.z)**2;if(distance<nearest){nearest=distance;groundY=height;}}} // Source vegetation belongs to real terrain, never the moving deck or bridge being replaced.
      const isDoor=entry.type==='stoneDoor'||entry.type==='transitDoor';
      const binding=await window.LiveRootMechanisms.bindRuntimeAsync({THREE,foliage:window.FoliageGenerator,specification,source:entry.source,scene:owner.scene,surfaces:DS,scope:SCOPE,id:'devruin-'+entry.id,type:entry.type,
        isOccupied:isDoor?()=>{const x=deps.player.x/deps.TILE,z=deps.player.y/deps.TILE;return x+PLAYER_RADIUS>closedBounds.min.x&&x-PLAYER_RADIUS<closedBounds.max.x&&z+PLAYER_RADIUS>closedBounds.min.z&&z-PLAYER_RADIUS<closedBounds.max.z;}:null,
        signal:owner.rootGrowthAbort.signal,recipe:{...growthOptions,seed:owner.sourceSeed+':'+entry.id,floorY:groundY-anchor.y,floorWidth:floorSize||6,floorDepth:floorSize||6,showGuide:false},rootFinish:{color:'#24211d',texture:'assets/textures/wibbly_surface.png'}});
      if(ruin!==owner){binding.dispose();throw Object.assign(new Error('Rooted ruin build cancelled.'),{name:'AbortError'});}owner.rootGrowthBindings.push(binding);
    }
    const occlusion=owner.occlusionMeshes; // Keep the same array referenced by the building map record.
    for(let index=occlusion.length-1;index>=0;index--)if(occlusion[index].userData?.rootGrowthSurfaceSuppressed)occlusion.splice(index,1);
    for(const binding of owner.rootGrowthBindings){const controller=binding.controller,guides=new Set();for(const state of [...(controller.commonState?[controller.commonState]:[]),...controller.states])for(const part of state.partPlan)guides.add(part.mesh);controller.group.traverse(mesh=>{if(mesh.isMesh&&!guides.has(mesh))occlusion.push(mesh);});}
    owner.rootedMechanisms=true;owner.occupancy?.refresh();
  }

  // Only one ruin build may be in flight. A second Enter press (or the Generate button, a site entry and the
  // Puzzle Lab racing) used to start a parallel build whose clearRuntime() tore down the first one's scene mid-way,
  // leaving two occupancy models/blockers and phantom collisions that snapped the player back to spawn.
  let ruinBuildInFlight=null;
  function singleFlight(impl){
    return function(...args){
      if(ruinBuildInFlight){
        console.warn('[Random Test Ruin] build already in progress; ignoring duplicate enter request.');
        return ruinBuildInFlight.then(()=>false,()=>false);
      }
      const run=Promise.resolve(impl(...args));
      const tracked=run.finally(()=>{if(ruinBuildInFlight===tracked)ruinBuildInFlight=null;});
      ruinBuildInFlight=tracked;
      return run;
    };
  }
  const generate=singleFlight(generateImpl), generateStoryVault=singleFlight(generateStoryVaultImpl), generateShaftTest=singleFlight(generateShaftTestImpl);

  async function generateImpl(seed=randomSeed(),opts={}) {
    if ((!devModeEnabled()&&!opts.site) || !deps || !buildingScenes) return false;
    const singleRoomTrial=opts.singleRoomTrial===true; // Keeps isolated dev generation out of wilderness sites and the authored Hachutu temple.
    if(singleRoomTrial&&(opts.site===true||opts.hachutu===true||!devModeEnabled()))return false;
    const specialDef = opts.specialBoss === true ? window.SpecialHarlyaoLiches?.defFor?.(opts.theme) : null; // Named guardian is explicit per wilderness site.
    if(opts.hachutu===true && (opts.site===true || !devModeEnabled()))return false; // Never let a wilderness entry select the experimental temple.
    requestedRuinType=opts.hachutu===true?'hachutu':null;
    generationLabel = singleRoomTrial?'Single-Room Puzzle Lab (Dev)':requestedRuinType==='hachutu' ? 'Hachutu Root Temple (Dev)' : specialDef?.tomb || opts.label || null; // Reuses one title for generated map and location arrival.
    const requestedSeed=Number(seed)>>>0; // Seed the user/test requested before solvability-driven retries derive alternates.
    const button=document.getElementById('devRandomTestRuinBtn'); if(button){button.disabled=true;button.textContent='Generating…';}
    const soloLaunch=document.getElementById('devRandomRuinSingleRoomBtn');if(soloLaunch)soloLaunch.disabled=true; // Prevent duplicate touch launches while the same generator is in flight.
    generationStartedMs=performance.now();generationMark('starting');
    const entryLoader=coverRuinEntry(); // Opaque, world-paused loader from the first build step until the carved walls are ready.
    try {
      if (deps.getCurrentArea?.() !== MAP_ID) returnAnchor=opts.returnAnchor||{area:deps.getCurrentArea?.(),x:deps.player.x,y:deps.player.y};
      clearRuntime(false);
      const puzzleOptions=readPuzzleGenerationOptions(); // Capture the user's simple-mode selection before booting the same-origin hidden tool; generation must not be able to fall back to defaults during iframe startup.
      const soloChoice=singleRoomTrial?window.DevRuinSingleRoomTrial?.pick(requestedSeed,opts.puzzleType||'weighted'):null; // One actual normal-plan challenge selection, fixed across solvability retries.
      if(singleRoomTrial&&!soloChoice)throw new Error('Single-room puzzle selector is unavailable.');
      const labFurnitureKey=window.DevRuinSingleRoomTrial?.AUTHORED_MECHANISMS?.[soloChoice?.kind]; // Only authored fixtures need a furniture definition.
      const labFurniture=labFurnitureKey?await window.AuthoredFurniture?.load?.(labFurnitureKey):null;
      if(!singleRoomTrial)await window.AuthoredFurniture?.load?.('ruinStoneBench'); // Native floors mount synchronously after furniture is ready.
      if(labFurnitureKey&&!labFurniture)throw new Error('Puzzle Lab could not load '+labFurnitureKey+'.');
       const nativeSoloType=singleRoomTrial?window.DevRuinSingleRoomTrial?.NATIVE_VARIANTS?.[soloChoice.kind]||null:null; // Selects an original V50 mechanism family instead of the layered challenge adapter.
      await window.DevRandomRuinConfig?.reload?.(); // docs/config/random-ruin/ruin-config.json; edits apply to the next ruin.
      const cfg=(path,fallback)=>window.DevRandomRuinConfig?.get?.(path,fallback)??fallback;
      const themeTypes = cfg('sanctum.boss.types', ['tothal', 'hronal', 'kanthic']).filter(type => ['tothal', 'hronal', 'kanthic'].includes(type)); // One seeded tradition owns this ruin's lich, loot and future themed features.
      const theme = ['tothal', 'hronal', 'kanthic'].includes(opts.theme) ? opts.theme : (themeTypes.length ? themeTypes : ['tothal', 'hronal', 'kanthic'])[requestedSeed % (themeTypes.length || 3)]; // Requested site seed keeps the theme stable across solvability retries.
      const ruinLichNameValue=(singleRoomTrial||requestedRuinType==='hachutu'||/\(Dev\)/.test(String(opts.label||'')))?null:ruinLichName(requestedSeed,specialDef); // Dev labs keep their own labels.
      if(ruinLichNameValue)generationLabel=ruinTitleFor(requestedSeed,ruinLichNameValue);
      if(requestedRuinType==='hachutu')Object.assign(puzzleOptions,{pressurePlate:false,brazier:false,glyphObelisk:false,stackedObelisk:false,linkedCubePillars:false,nestedRoom:false}); // Freeze the separate Hachutu selection before every V50 solvability retry.
      puzzleOptions.lavaBasin = theme === 'hronal' && puzzleOptions.lavaBasin; // Only Hronal sites contain lava, including rope-basin set pieces.
      const rootMechanismsRequested=!singleRoomTrial&&(requestedRuinType==='hachutu'||(typeof opts.rootMechanisms==='boolean'?opts.rootMechanisms:cfg('generation.rootMechanisms',false)===true)); // Frozen for rerolls and this specific generation.
      const stoneAgeRequested=!singleRoomTrial&&(requestedRuinType==='hachutu'||opts.stoneAge===true||(opts.stoneAge!==false&&!opts.site&&rootMechanismsRequested)); // The Dev checkbox builds a whole Stone Age ruin; external legacy site generation is unchanged.
       const maxAttempts=Math.max(1,Math.round(cfg('generation.maxSolvabilityAttempts',MAX_SOLVABILITY_ATTEMPTS)));
      generationMark('loading-generator-frame');
      const api=await ensureGeneratorFrame();
      generationMark('generator-frame-ready');
      lastGenerationAudit={requestedSeed,acceptedSeed:null,attempts:[]};

      for(let attempt=0;attempt<maxAttempts;attempt++){
        if(opts.canEnter&&!opts.canEnter())throw new Error('The player left the cave entrance.'); // Stop abandoned cave builds before another retry.
        if(attempt>0) clearRuntime(false);
        entryPadX=PAD;entryPadZ=PAD;
        const candidateSeed=generationCandidateSeed(requestedSeed,attempt); // Deterministic retry seed so rejected layouts can be reproduced from diagnostics.
        if(button) button.textContent=attempt?'Retrying '+(attempt+1)+'/'+maxAttempts+'…':'Generating…';
        const trialChance=Math.max(0,Math.min(1,Number(cfg(opts.site?'moduleChances.composedTrialSite':'moduleChances.composedTrialDev',opts.site?.55:.48))||0)); // Hronal encounters can roll at real sites and ordinary dev generation; old opt-in is still supported.
        const trialRequested=!singleRoomTrial&&requestedRuinType!=='hachutu'&&(opts.composedTrial===true||(opts.composedTrial!==false&&theme==='hronal'&&moduleRoll(candidateSeed,0x735281ac)<trialChance));
        const singleVestibule=singleRoomTrial||(requestedRuinType!=='hachutu'&&!stoneAgeRequested); // Ordinary Harlyao ruins use one V50 entrance; rooted Stone Age and Hachutu retain authored door/root networks.
        generationMark('generating-v50-layout-'+(attempt+1));
        const generated=await api.generateInteriorLocale({seed:'dev-'+candidateSeed.toString(36),
          size:cfg('generation.size','medium'),density:cfg('generation.density',62),
          roomMin:singleVestibule?1:cfg('generation.roomMin',3),
          roomMax:singleVestibule?1:cfg('generation.roomMax',6),singleRoom:singleVestibule,singleRoomLab:singleRoomTrial, // Avoid a default core moat or raised treasure display conflicting with the one selected challenge.
          ...(soloChoice?.mode==='mechanism'||nativeSoloType==='brazier'?{roomPreset:'veryLarge'}:singleRoomTrial&&(['statueDefense','ropeChain','findBlocks'].includes(soloChoice.kind)||nativeSoloType)?{roomPreset:['statueDefense','ropeChain','nativePushBlock','findBlocks'].includes(soloChoice.kind)?'veryLarge':nativeSoloType==='glyphObelisk'?'medium':'large'}:{}), // The torch run and standalone mechanisms need a clear chamber.
          puzzles:singleVestibule?{
             ...Object.fromEntries(Object.keys(puzzleOptions).map(key=>[key,false])),
             ...(nativeSoloType?{[nativeSoloType]:true,maxPerRoom:1,...(nativeSoloType==='brazier'?{stackedObelisk:true}:{})}:{})
           }:puzzleOptions,
           nativePuzzle:nativeSoloType, // The embedded V50 generator authors its real stone gate and matching activator inside the lab.
          ...(stoneAgeRequested?{pieceSet:'stoneAge',floorProps:'pillarsOnly'}:{})}).catch(error=>{
            const fixtureRejected=nativeSoloType&&String(error?.message).includes('V50 one-room '+nativeSoloType+' fixture was not authored:');
            if(error?.name!=='V50PillarClearanceError'&&!fixtureRejected)throw error;
            lastGenerationAudit.attempts.push({seed:candidateSeed,ok:false,failures:[error.message]});
            return null; // Try the next deterministic seed when V50 cannot fit the requested fixture or a clear pillar face.
          });
        if(!generated)continue;
        generationMark('projecting-v50-layout-'+(attempt+1));
        const meta=generated.locale?.meta?.interiorShell; if(!meta) throw new Error('V50 generated no interiorShell metadata.');
        if(singleVestibule&&meta.rooms?.length!==1)throw new Error('V50 failed to generate exactly one vestibule room.');
        const placement=singleVestibule&&!singleRoomTrial?window.RuinV50Vestibule?.compose?.({
          meta,seed:candidateSeed,LayerPlan:window.RuinLayerPlan,ShaftHub:window.ShaftHub,
          Connector:window.RuinShaftConnector,tileScale:RUIN_TILE_SCALE,plinthTrial:trialRequested,tier:opts.tier||null,theme,
          shaftTraversal:devModeEnabled()&&!opts.site?(opts.shaftTraversal||null):null, // Developer-only: force a central-shaft puzzle (e.g. 'ropeSwings').
        }):null; // Derived from the V50 entrance face, not a post-hoc exterior corridor.
        if(singleVestibule&&!singleRoomTrial&&!placement)throw new Error('Ruin V50 vestibule placement module missing.');
        entryPadX=placement?.padX??PAD;entryPadZ=placement?.padZ??PAD;
        const planned=singleRoomTrial?null:placement?.plan||window.RuinLayerPlan?.compose?.({
          seed:candidateSeed,spacing:64,anchorX:320,anchorZ:320,
          shaftSize:45,floorHeight:16,shaftTraversal:requestedRuinType==='hachutu'?'buttress':null,nativeV50:requestedRuinType!=='hachutu',plinthTrial:trialRequested,theme,
        });
        if(!singleRoomTrial&&!planned?.ok)throw new Error('Pre-generation shaft reservation is invalid.');
        api.snapMechanismState(0); api.pausePreviewLoop();
        const roots=api.takePreviewRoots({snapshot:true,floor:0}); // Preserve V50 floor-zero meshes when the iframe next generates upper floor graphs.
        const rec=makeMapRecord(candidateSeed,generated,roots,meta,{compactVestibule:singleVestibule&&!singleRoomTrial,singleRoomTrial});
        if(singleVestibule&&!singleRoomTrial){
          rec.spawn=window.RuinV50Vestibule.spawnAcrossRoom({meta,padX:entryPadX,padZ:entryPadZ,
            tileScale:RUIN_TILE_SCALE,floorSet:rec.floorSet});
          rec.mapData.exits[0].tiles=[[Math.floor(rec.spawn.x),Math.floor(rec.spawn.z)]];
        }
        buildingScenes.set(MAP_ID,rec);
        ruin={preplannedShaft:planned,nativeV50Pending:[],seed:candidateSeed,hachutu:requestedRuinType==='hachutu',theme,lichName:ruinLichNameValue,tier:opts.tier||null,specialBoss:!!specialDef,ruinName:generationLabel,specialGlyph:specialDef?.glyph||null,requestedSeed,sourceSeed:generated.seed,api,locale:generated.locale,meta,puzzleOptions:{...puzzleOptions},puzzleGeneration:generated.puzzleGeneration,labFurniture,
          entranceWallPlanes:generated.runtimeWallPlanes,entranceHallways:generated.runtimeHallways,
          ...rec,compactVestibule:singleVestibule&&!singleRoomTrial,singleRoomTrial:soloChoice,noLoot:singleRoomTrial,entryFloorSet:new Set(rec.floorSet),mechanisms:new Map(),controls:[],activators:[],pushBlocks:[],supportId:null,supportY:0,falling:null,generationAttempt:attempt+1,stoneAgeRequested,stoneAge:false,composedTrialForced:opts.composedTrial===true}; // Rerolls only retain explicit overrides, never an automatically selected encounter. // Keep parent-runtime safe-path/rope/trap flags that the V50 API correctly ignores.
        registerFloor(meta); discoverRuntimeObjects();

        generationMark('auditing-solvability-'+(attempt+1));
        const solvability=Solvability.audit(ruin,{scope:SCOPE,pad:PAD,padX:entryPadX,padZ:entryPadZ,tileScale:RUIN_TILE_SCALE,controlRange:CONTROL_RANGE,playerRadius:PLAYER_RADIUS,maxStepHeight:MAX_STEP_HEIGHT}); // Runs before entry against the same collision/support runtime the player will use.
        ruin.solvability=solvability;
        lastGenerationAudit.attempts.push({seed:candidateSeed,ok:!!solvability.ok,failures:(solvability.failures||[]).slice(),rooms:solvability.rooms||[],unsolvedMechanisms:solvability.unsolvedMechanisms||[]});
        if(!solvability.ok){
          console.warn('[Random Test Ruin solvability] rejected candidate',candidateSeed,solvability);
          continue;
        }

        generationMark('preloading-patterns');
        await window.RepoPatternLibrary?.load?.(); // Author-exported collectible definitions must be ready before deterministic ruin selection.
        await window.RuinPatternSurfaceRules?.ready; await window.RuinPatternSurfaceRules?.preloadPieces?.(ruin.localeRoot); // Per-piece enable/scale rules (Dev Companion + Furniture Author patternScale).
        const bossBodyColor3 = specialDef ? window.SpecialHarlyaoLiches?.specialRoster?.(theme)?.appearance?.bodyColors?.C?.hex : null; // Read the named lich's actual Body Color 3, never an independent wall-ink constant.
        ruin.specialBodyColor3 = bossBodyColor3; // Mobile dungeon diagnostics can compare wall glow against the eventual guardian portrait.
        ruin.lichColor = bossBodyColor3 || traditionWalls(theme,candidateSeed)?.ink || null; // Wing braziers burn in this lich's colour (named tomb: its exact wall-glow colour; others: their tradition's lich).
        if(!ruin.hachutu)window.FurniturePatternSurfaces?.decorateRuin?.(ruin.localeRoot, candidateSeed, specialDef ? { specialBoss:true, patternId:specialDef.glyph, ink:bossBodyColor3 } : traditionWalls(theme,candidateSeed)); // No Harlyao wall glyphs inside the Hachutu temple. // The same C hex colors both emissive wall motifs and the boss's dyed eyes.
        if(theme==='kanthic'&&!ruin.hachutu&&rec.ceilingMesh){
          const roof=rec.ceilingMesh; // Original V50 vestibule or standalone chamber roof lies outside the furniture locale root.
          roof.userData.ruinCeilingPattern=true;
          window.FurniturePatternSurfaces?.setRuinAwardTarget?.(roof,ruin.localeRoot);
          window.FurniturePatternSurfaces?.decorateRuin?.(roof,candidateSeed,specialDef?{specialBoss:true,patternId:specialDef.glyph,ink:bossBodyColor3}:traditionWalls(theme,candidateSeed));
        }
        generationMark('preparing-stone-age');
        if(stoneAgeRequested)await prepareStoneAgeScenery(ruin);
        generationMark('preparing-live-roots');
        // Hachutu's exclusive wing is composed by dev-hachutu-ruin.js, but the V50 vestibule it sits behind still has
        // ordinary Harlyao doors: those are the Root Growth Author's door guides, so they get the same rooted
        // mechanism binding as any Stone Age ruin. Puzzles are off in this ruin type, so only the doors bind; a light
        // recipe (few branches/strands, thin floor cover) keeps generation bounded. A failure here is recorded, never fatal.
        if(ruin.hachutu){
          ruin.hachutuRootComposer=true;ruin.rootGrowthBindings=[];ruin.rootedMechanisms=false;
          const started=performance.now();
          try{await prepareRootMechanisms(ruin,{maxBindings:6,floorSize:3.5,branchCount:3,strandLimit:14,floorDensity:.15,targetDensity:.4,...(opts.rootRecipe||{})});}
          catch(error){
            if(error?.name==='AbortError')throw error;
            ruin.vestibuleRootError=String(error?.message||error);console.warn('[Hachutu] vestibule door roots unavailable:',error);
            for(const binding of ruin.rootGrowthBindings||[])try{binding.dispose();}catch(_){}
            ruin.rootGrowthBindings=[];ruin.rootedMechanisms=false;
          }
          ruin.vestibuleRootMs=Math.round(performance.now()-started);
          ruin.vestibuleStone=window.DevHachutuVestibuleStone?.swapDoors?.(ruin,{seed:ruin.sourceSeed})||null; // Unbound doors get rockified stone-age skins too.
        }else if(rootMechanismsRequested)await prepareRootMechanisms(ruin,opts.rootRecipe||{});
        const nativeSnapshots=[]; // Actual V50 upper-floor ownership belongs to the planned rooms; Hachutu has no ordinary V50 upper-floor reservations.
        ruin.nativeV50Pending=nativeSnapshots;
        if(planned?.nativeFloorCount){
          generationMark('generating-native-v50-floors');
          try{
            await window.RuinV50NativeFloors.generateFloors({
              api,plan:planned,seed:candidateSeed,density:cfg('generation.density',62),records:nativeSnapshots,
              ...(stoneAgeRequested?{pieceSet:'stoneAge',floorProps:'pillarsOnly'}:{}),
            });
          }catch(error){
            if(error?.name!=='V50PillarClearanceError')throw error;
            lastGenerationAudit.attempts.push({seed:candidateSeed,ok:false,failures:[error.message]});
            continue; // clearRuntime(false) on the next attempt disposes any previously accepted floor snapshots.
          } // Skip expensive, unrelated room generation entirely for the five-room Hachutu root temple while preserving its climbable 3D shaft.
        }
        // Upper V50 stories reuse the source room's furniture-pattern pipeline.
        if(!ruin.hachutu)for(const item of nativeSnapshots){
          await window.RuinPatternSurfaceRules?.preloadPieces?.(item.roots.localeRoot);
          const ids=window.FurniturePatternSurfaces?.decorateRuin?.(item.roots.localeRoot,candidateSeed,
            specialDef?{specialBoss:true,patternId:specialDef.glyph,ink:bossBodyColor3}:traditionWalls(theme,candidateSeed))||[];
          ruin.localeRoot.userData.ruinPatternIds=[...new Set([
            ...(ruin.localeRoot.userData.ruinPatternIds||[]),...ids,
          ])];
        }
        generationMark('composing-preplanned-multifloor-shaft');
        try{if(!singleRoomTrial)attachShaftHub(rec,candidateSeed,{preplanned:planned,nativeFloors:nativeSnapshots});}
        catch(error){
          lastGenerationAudit.attempts.push({seed:candidateSeed,ok:false,failures:['shaft entry: '+String(error?.message||error)]});
          console.warn('[V50 vestibule connector] disconnected candidate',candidateSeed,error);
          if(attempt+1<maxAttempts)continue;
          throw error;
        }
        ruin.nativeV50Pending=null; // The mounted native runtime now owns these exact scene roots and their disposal.
        registerUpperStoryCameraObstacles(ruin);
        lastGenerationAudit.acceptedSeed=candidateSeed;
        generationMark('entering-ruin');
        await enterRuin(opts.canEnter); updateBadge();
        generationMark('entered');
        releaseRuinEntry(entryLoader,'npc-area-ready'); // Settle gate: waits for arrival preparation and tracked engraving atlases.
        const retryCount=attempt;
        if(singleRoomTrial)deps.showToast?.(soloChoice.kind==='nativePushBlock'
          ?'Walk into a flat side to push the block. Interact pushes it one space. No loot.'
          :'Puzzle Lab: '+soloChoice.kind+' · one room · no loot.',true);
        else if(opts.site) deps.showToast?.('You enter the '+(opts.label||'ruin').toLowerCase()+'.',true);
        else deps.showToast?.(retryCount?('Rejected '+retryCount+' unsolvable ruin'+(retryCount===1?'':'s')+'; entered #'+candidateSeed+'.'):('Entered Random Test Ruin #'+candidateSeed+' as '+MAP_ID+'.'),true);
        return true;
      }

      const last=lastGenerationAudit.attempts[lastGenerationAudit.attempts.length-1];
      throw new Error('No solvable ruin found in '+maxAttempts+' attempts'+(last?.failures?.length?': '+last.failures[0]:'')+'.');
    } catch(error) {
      generationMark('failed-'+String(error?.message||error).slice(0,80));
      releaseRuinEntry(entryLoader,'ruin-generation-failed'); // Not a settle reason: no arrival happened, so lift without waiting for one.
      console.error('[Random Test Ruin interior]',error);
      if(singleRoomTrial&&deps.getCurrentArea?.()===MAP_ID)await leaveRuin();
      else clearRuntime(true);
      deps.showToast?.('Random Test Ruin failed: '+error.message,false);
      return false;
    }
    finally { releaseRuinEntry(entryLoader,'ruin-generation-failed'); if(button){button.disabled=false;button.textContent='Generate';} if(soloLaunch)soloLaunch.disabled=false; } // Idempotent: never leaves the loader or its task open.
  }

  // Fixed story ruin: intentionally bypass V50 generation and all puzzle/boss composers.
  // It still uses this module's normal _buildingScenes, scene transition, floor support,
  // player-mesh ownership and exit lifecycle, so it is a real playable interior.
  async function generateStoryVaultImpl(options = {}) {
    if (!deps || !buildingScenes || !window.DelversGuild?.hasTalisman?.()) return false;
    if (!['search','report'].includes(window.DelversGuild?.vaultPhase?.())) return false;
    const sourceArea=deps.getCurrentArea?.(); // A delayed generator must not teleport a player who changed maps.
    generationStartedMs=performance.now();generationMark('story-vault-furniture');
    let pendingRoot=null; // Own partial meshes until the completed runtime record takes ownership.
    try {
      if (deps.getCurrentArea?.() !== MAP_ID) returnAnchor = options.returnAnchor || {
        area:deps.getCurrentArea?.(), x:deps.player.x, y:deps.player.y,
      };
      clearRuntime(false);
      generationLabel = 'Forgotten Harlyao Vault';
      const cols = 13, rows = 30; // Fixed hall-to-chamber geometry, used by grid, collision, camera, and authored footprint paths.
      const walkable = new Set(); // Exactly the hallway and one end chamber; no side rooms, puzzles, or randomness.
      for (let z = 13; z <= 27; z++) for (let x = 5; x <= 7; x++) walkable.add(x + ',' + z);
      for (let z = 3; z <= 12; z++) for (let x = 2; x <= 10; x++) walkable.add(x + ',' + z);
      const grid = Array.from({length:rows}, (_,z) => Array.from({length:cols}, (_,x) => makeTile(walkable.has(x + ',' + z))));
      const Faces = window.RuinWallFaces, furniture = window.AuthoredFurniture;
      const makeMaterial = window.ProceduralFurniture?.makePartMaterial;
      if (!Faces?.buildQuads || !furniture?.load || !furniture?.buildGroup || !makeMaterial)
        throw new Error('Shared ruin masonry or furniture runtime is unavailable.');
      const [greatDoorData, pedestalData, passageData, pillarData, brazierData] = await Promise.all(
        ['ruinGreatDoor','ruinDisplayPedestal','ruinPassageDoor','ruinTargetPillar','ruinStandingBrazier'].map(key => furniture.load(key)));
      if (![greatDoorData,pedestalData].every(data => data?.parts?.length))
        throw new Error('Could not load the authored vault furniture.');
      const scene = new THREE.Scene(), root = new THREE.Group(), particles = new THREE.Group();
      scene.name = MAP_ID;
      scene.background = new THREE.Color(0x2a1a0a);
      root.name = 'fixed_harlyao_story_vault';
      pendingRoot=root;
      scene.add(root, particles);
      const stone = makeMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',
        materialFillMode:'never',color:'#7a746b'}); // Same unfilled stone PNG as V50 and the generated wings.
      const wallStone = Faces.visibleWallMaterial(THREE,stone); // Isolated two-sided walls; floor and roof retain their own facing.
      const wallHeight = window.RuinRoomSystem?.WALL_HEIGHT || 3.6; // Match the generated wing ceiling datum.
      const occlusionMeshes = []; // Camera boom receives the individual merged wall runs, not the roof.
      const mask = new Uint8Array(cols*rows), edges = []; // Shared generation-only floor and perimeter geometry input.
      entryPadX=0; entryPadZ=0; floorHeights.clear(); floorCellSize=1;
      DS.clearScope(SCOPE);
      for (const key of walkable) {
        const [x,z] = key.split(',').map(Number);
        mask[z*cols+x]=1;
        floorHeights.set(key,0);
        DS.registerSurface({id:'story-vault-floor-'+key,scope:SCOPE,
          bounds:{minX:x,maxX:x+1,minZ:z,maxZ:z+1},topY:0,priority:2});
        for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
          if (walkable.has((x+dx)+','+(z+dz))) continue; // Fully sealed: the player climbs back out the way they dug in.
          edges.push(dx
            ? {along:'z',line:x+(dx>0?1:0),from:z,to:z+1,side:-dx}
            : {along:'x',line:z+(dz>0?1:0),from:x,to:x+1,side:-dz});
        }
      }
      const rects = Faces.mergeMask(mask,cols,rows); // Reuse the real generated-wing patch UV and greedy face mesher.
      const patch = {h:6,v:6};
      const horizontal = (side,y) => Faces.buildQuads(rects.map(r=>({
        axis:'y',side,plane:0,a0:r.i0,a1:r.i1,b0:r.j0,b1:r.j1
      })),{origin:{x:0,y,z:0},size:{x:1,y:1,z:1},patch});
      const masonry = (name,data,material) => {
        const mesh = new THREE.Mesh(Faces.toGeometry(THREE,data),material);
        mesh.name=name;
        mesh.userData.ruinNoPattern=true; // Story vault masonry must remain plain, including on later decoration passes.
        mesh.castShadow=false;mesh.receiveShadow=false;
        root.add(mesh);return mesh;
      };
      const floorMesh = masonry('story_vault_floor',horizontal(1,0),stone);
      floorMesh.userData.hobunjiGroundTopFacesOnly=true;
      const ceilingMesh = masonry('story_vault_ceiling',horizontal(-1,wallHeight),stone);
      Object.assign(ceilingMesh.userData,{devRuinFootprintIgnore:true,devRandomRuinCeiling:true,
        devRandomRuinCeilingCells:walkable.size,devRandomRuinCeilingY:wallHeight});
      const runs = Faces.mergeEdges(edges), wallOptions={y0:0,y1:wallHeight,thickness:.14,patch};
      for (const [i,run] of runs.entries()) {
        const wall=masonry('story_vault_wall_'+i,Faces.buildEdgeWallQuads([run],wallOptions),wallStone);
        wall.userData.ruinInteriorWall=true;occlusionMeshes.push(wall);
      }
      masonry('story_vault_wall_ends',Faces.buildEdgeCapQuads(runs,wallOptions),wallStone);
      // Authored furniture is visual-only here: strip the intact door leaf, its
      // puzzle/decals, and all item placements. The existing walkable threshold
      // and single investigation interaction remain the gameplay authorities.
      const buildProp=(data,name,x,z,sx=1,sy=1,sz=1,yaw=0)=>{
        const model={...data,puzzle:null,decals:[],recognizedSurfaces:[],itemPlacements:[]};
        const prop=furniture.buildGroup(model);
        prop.name=name;prop.position.set(x,0,z);prop.scale.set(sx,sy,sz);prop.rotation.y=yaw;
        prop.traverse(node=>{node.userData.ruinNoPattern=true;node.userData.devRuinFootprintIgnore=true;});
        root.add(prop);return prop;
      };
      const doorZ=12.95; // Original story threshold between the hall and altar chamber.
      const doorScale={x:.95,y:wallHeight/3.74,z:1}; // Frame fitted to the vault's ceiling datum.
      const doorFrame=buildProp({...greatDoorData,parts:greatDoorData.parts.filter(part=>part.id!=='leaf')},
        'story_vault_shattered_great_door',6.5,doorZ,doorScale.x,doorScale.y,doorScale.z);
      // The leaf was torn in two by corrupted root magic: two full-height debrisified halves stand against
      // their own jamb with the fractured edge facing the opening. Nothing else is rubble.
      const breach={generator:'DebrisifierV50',clusters:0,triangles:0,blockers:0,fallback:false,error:null}; // Mobile vault diagnostics.
      const breachMeshes=[]; // Stage all geometry before mounting, so a failed pass can fall back atomically.
      const leaf=greatDoorData.parts.find(part=>part.id==='leaf')?.transform;
      const post=greatDoorData.parts.find(part=>part.id==='post_left')?.transform;
      const jambX=post?Math.abs(post.x)-post.sx/2:1.6; // Inner face of each post, in door-local units.
      const LANE_CLEAR=.68; // World X from the door centre that stays open: footprint lanes (6.04/6.95) plus decal half-width.
      const halfWidth=jambX*doorScale.x-LANE_CLEAR; // As wide as each half can be while the ancient trail stays visible.
      const halfSize=leaf?[halfWidth,leaf.sy*doorScale.y,leaf.sz*doorScale.z]:null; // Full door height and thickness.
      const halves=[{side:'left',sign:-1},{side:'right',sign:1}];
      const mirrorX=geometry=>{ // Reflect in X and swap each triangle's 2nd/3rd vertex so faces stay front-facing.
        geometry.scale(-1,1,1);
        if(geometry.index){const idx=geometry.index.array;for(let i=0;i<idx.length;i+=3){const t=idx[i+1];idx[i+1]=idx[i+2];idx[i+2]=t;}geometry.index.needsUpdate=true;return;}
        for(const attr of Object.values(geometry.attributes)){
          const a=attr.array,n=attr.itemSize;
          for(let v=0;v<attr.count;v+=3)for(let k=0;k<n;k++){const i1=(v+1)*n+k,i2=(v+2)*n+k,t=a[i1];a[i1]=a[i2];a[i2]=t;}
          attr.needsUpdate=true;
        }
      };
      const placeHalf=(mesh,sign)=>{ // Outer (jamb) edge flush with the post; torn edge toward the doorway centre.
        const box=mesh.geometry.boundingBox;
        const jamb=6.5+sign*jambX*doorScale.x;
        mesh.position.set(sign<0?jamb-box.min.x:jamb-box.max.x,0,doorZ+(leaf?.z||0)*doorScale.z);
      };
      // Hallway pillars, cracked down the middle: each half leans away from the trail until its top rests on
      // its side wall, as if the same roots dragged them apart. Sized from the authored ruin pillar shaft.
      const PILLAR_ZS=[16,21]; // Between the open passage frames at 18.5/23.5.
      const PILLAR_LEAN=9*Math.PI/180;
      const shaft=pillarData?.parts?.find(part=>part.id==='shaft')?.transform;
      const pillarHalf=[(shaft?.sx||.62)/2,3,shaft?.sz||.62]; // Half a shaft, tall enough to reach a lean against the wall.
      const placePillarHalf=(mesh,sign,z)=>{ // Pivot on the inner foot, lean outward, slide until the top touches the wall.
        const g=mesh.geometry;g.computeBoundingBox();
        g.translate(sign<0?-g.boundingBox.max.x:-g.boundingBox.min.x,0,0);g.computeBoundingBox();g.computeBoundingSphere();
        mesh.rotation.z=sign<0?PILLAR_LEAN:-PILLAR_LEAN;mesh.position.set(0,0,z);mesh.updateMatrixWorld(true);
        const box=new THREE.Box3().setFromObject(mesh),wall=sign<0?5.02:7.98;
        mesh.position.x=sign<0?wall-box.min.x:wall-box.max.x;mesh.updateMatrixWorld(true);
        mesh.userData.worldBounds=new THREE.Box3().setFromObject(mesh); // Leaning: blockers use world bounds, not local.
      };
      const pillarSites=PILLAR_ZS.flatMap(z=>halves.map(h=>({...h,z})));
      try {
        if(!leaf||!halfSize)throw new Error('Authored Great Door leaf missing');
        generationMark('story-vault-fracturing-breach');
        const api=await ensureGeneratorFrame();
        if(!api.damageStaticSlab)throw new Error('V50 static fracture API unavailable');
        for(const {side,sign} of halves){
          // Vertical left/right cut; the severed strip is discarded so a jagged edge remains on the kept side.
          const geometry=api.damageStaticSlab({size:[leaf.sx/2,leaf.sy,leaf.sz],seed:'harlyao-vault-torn-door-'+side,
            recipe:{axis:'x',cut:82,tiltX:4,tiltZ:-3,jagged:40,crumble:70,upperMode:'discard',rubble:0,groundRubble:false}});
          try{
            if(sign>0)mirrorX(geometry); // Mirror the right half so its torn edge also faces the middle.
            geometry.computeBoundingBox();
            const box=geometry.boundingBox,dx=box.max.x-box.min.x,dy=box.max.y,dz=box.max.z-box.min.z;
            if(![dx,dy,dz].every(Number.isFinite)||dx<=0||dy<=0||dz<=0)throw new Error('Invalid torn half bounds');
            geometry.translate(0,0,-(box.min.z+box.max.z)/2);
            geometry.scale(halfSize[0]/dx,halfSize[1]/dy,halfSize[2]/dz); // Fit the fractured bounds, jagged edge included.
            geometry.computeBoundingBox();geometry.computeBoundingSphere();
            const mesh=new THREE.Mesh(geometry,stone);
            mesh.name='story_vault_torn_door_'+side;placeHalf(mesh,sign);
            Object.assign(mesh.userData,{ruinNoPattern:true,devRuinFootprintIgnore:true,ancientBreach:true});
            mesh.castShadow=false;mesh.receiveShadow=false;mesh.layers?.disable(1);
            breachMeshes.push(mesh);
            breach.triangles+=geometry.attributes.position.count/3;
          }catch(error){geometry.dispose?.();throw error;}
        }
        for(const {side,sign,z} of pillarSites){
          const geometry=api.damageStaticSlab({size:[pillarHalf[0]*2,pillarHalf[1],pillarHalf[2]],seed:'harlyao-vault-cracked-pillar-'+z+'-'+side,
            recipe:{axis:'x',cut:50,tiltX:6,tiltZ:-4,jagged:40,crumble:75,upperMode:'discard',rubble:0,groundRubble:false}});
          try{
            if(sign>0)mirrorX(geometry);
            geometry.computeBoundingBox();
            const box=geometry.boundingBox,dx=box.max.x-box.min.x,dy=box.max.y,dz=box.max.z-box.min.z;
            if(![dx,dy,dz].every(Number.isFinite)||dx<=0||dy<=0||dz<=0)throw new Error('Invalid cracked pillar bounds');
            geometry.translate(0,0,-(box.min.z+box.max.z)/2);
            geometry.scale(pillarHalf[0]/dx,pillarHalf[1]/dy,pillarHalf[2]/dz);
            const mesh=new THREE.Mesh(geometry,stone);
            mesh.name='story_vault_cracked_pillar_'+z+'_'+side;placePillarHalf(mesh,sign,z);
            Object.assign(mesh.userData,{ruinNoPattern:true,devRuinFootprintIgnore:true,ancientBreach:true});
            mesh.castShadow=false;mesh.receiveShadow=false;mesh.layers?.disable(1);
            breachMeshes.push(mesh);
            breach.triangles+=geometry.attributes.position.count/3;
          }catch(error){geometry.dispose?.();throw error;}
        }
      }catch(error){
        for(const mesh of breachMeshes)mesh.geometry.dispose?.();
        breachMeshes.length=0;
        breach.fallback=true;breach.error=String(error?.message||error);breach.triangles=0;
        window.__farmLog?.('[Harlyao story vault] Torn door fallback: '+breach.error,'warn');
        if(halfSize)for(const {side,sign} of halves){ // Plain halves keep the same silhouette and clearance.
          const geometry=new THREE.BoxGeometry(...halfSize);geometry.translate(0,halfSize[1]/2,0);geometry.computeBoundingBox();
          const mesh=new THREE.Mesh(geometry,stone);mesh.name='story_vault_torn_door_'+side;placeHalf(mesh,sign);
          Object.assign(mesh.userData,{ruinNoPattern:true,devRuinFootprintIgnore:true,ancientBreach:true});
          breachMeshes.push(mesh);
        }
        for(const {side,sign,z} of pillarSites){
          const geometry=new THREE.BoxGeometry(...pillarHalf);geometry.translate(0,pillarHalf[1]/2,0);
          const mesh=new THREE.Mesh(geometry,stone);mesh.name='story_vault_cracked_pillar_'+z+'_'+side;placePillarHalf(mesh,sign,z);
          Object.assign(mesh.userData,{ruinNoPattern:true,devRuinFootprintIgnore:true,ancientBreach:true});
          breachMeshes.push(mesh);
        }
      }
      for(const mesh of breachMeshes){
        root.add(mesh);
        const w=mesh.userData.worldBounds,b=mesh.geometry.boundingBox,p=mesh.position,top=w?w.max.y:b.max.y; // Fixed bounds: solid stone.
        DS.registerBlocker({id:mesh.name,scope:SCOPE,
          bounds:w?{minX:w.min.x,maxX:w.max.x,minZ:w.min.z,maxZ:w.max.z}:{minX:p.x+b.min.x,maxX:p.x+b.max.x,minZ:p.z+b.min.z,maxZ:p.z+b.max.z},
          blocksAt:(_x,_z,height,_record,_radius,options)=>{
            const feet=Number(options.worldY??options.y??0);
            return feet<top-1e-5&&feet+height>1e-5;
          }});
        breach.blockers++;
      }
      breach.clusters=breachMeshes.length;
      // Corrupted roots emerge from the approach walls and spread over the cracked pillars (which rest against
      // those walls), the door frame and both torn halves: ONE cover over all of it, so strands run continuously
      // from wall onto stone. Grown after entry by the Root Growth Author's own cover solver
      // (LiveRootGrowth.createCoverAsync + the Life Temple root recipes); never blocks entry.
      breach.roots={state:'pending',strands:0,error:null};
      const growDoorRoots=async()=>{
        const LRG=window.LiveRootGrowth,FG=window.FoliageGenerator;
        try{
          if(!LRG?.createCoverAsync||!FG?.normalizeSurfaceGrowth)throw new Error('Root Growth Author cover is unavailable.');
          const response=await fetch(new URL('config/pieces/temple.json',document.baseURI));
          if(!response.ok)throw new Error('temple.json HTTP '+response.status);
          const authored=((await response.json()).surfaceGrowth||[]).filter(item=>item.kind==='roots');
          if(!authored.length)throw new Error('Life Temple root recipe is missing.');
          const CR=window.CorruptedRoots,rootColor=CR?.COLOR||'#24211d'; // Shared Hachutu corrupted-root look (js/root-materials.js).
          // The temple's own root layers at 80% radius, laid ON the stone (inset 0: the temple's negative inset
          // buries anything thinner than its own roots). `amount` scales each cover's strand budget; `natural`
          // adds a free-spreading layer, because cornerFill/wrap cling to edges and leave flat wall faces bare.
          const recipesFor=(amount,natural)=>{
            const base=authored.filter(item=>item.target!=='floors').map(({rootMaterial:_t,...item})=>({...item,target:'walls',color:rootColor,
              radius:item.radius*.8,count:Math.max(3,Math.min(80,Math.round(item.count*amount))),strandLimit:Math.max(3,Math.min(80,Math.round(item.strandLimit*amount))),
              density:Math.min(1,item.density*amount),radiusScaleMin:.45,radiusScaleMax:1.6,curl:Math.min(2,item.curl*1.4),inset:0})); // Wide thickness spread and extra curl: chaotic, not combed.
            const wrap=base.find(item=>item.style==='wrap')||base[0];
            if(natural&&wrap)base.push({...wrap,seed:wrap.seed+':wall-trail',style:'natural',count:Math.round(28*amount),strandLimit:80,density:1,length:9,curl:1.8}); // Long, writhing runs that trail along the wall.
            return CR?.recipes?CR.recipes(base):base.map(item=>({...item,rootMaterial:'corrupted'}));
          };
          const cloneAsWall=(target,source)=>{
            const copy=source.clone(true);
            copy.traverse(node=>{if(node.isMesh)node.userData={...node.userData,surfaceFoliageRole:'walls'};});
            target.add(copy);
          };
          // The roots followed the thieves in: a band along the lower walls, thickening toward the door where they
          // anchored to pull it apart. A cover caps each layer at 80 strands and does not share its budget out by
          // area, so each wall is three sections (entry -> door: more roots), each its own cover with any cracked
          // pillar leaning there, plus one cover for the door frame and torn halves.
          const SECTIONS=[[doorZ,17.95,1.3],[17.95,22.95,1],[22.95,28,.7]]; // [z0, z1, strand amount]
          const BANDS={w:[2.5,1.5,1.9],e:[1.7,2.3,1.3]}; // Root band height per section (from the floor): a ragged, uneven top edge.
          const jobs=[];
          for(const [x,facing] of [[5,1],[8,-1]])for(const [index,[z0,z1,amount]] of SECTIONS.entries()){
            const BAND=BANDS[facing>0?'w':'e'][index];
            const target=new THREE.Group(); // Root-space clones: growth lands on the visible stone.
            const proxy=new THREE.Mesh(new THREE.PlaneGeometry(z1-z0,BAND,8,3),new THREE.MeshBasicMaterial({color:0x363733})); // Visible face only.
            proxy.rotation.y=facing>0?Math.PI/2:-Math.PI/2; // Plane normal +Z turned to face into the hall.
            proxy.position.set(x,BAND/2,(z0+z1)/2);proxy.userData={surfaceFoliageRole:'walls',vaultWallProxy:true};target.add(proxy);
            jobs.push([target,amount,true,'wall-'+(facing>0?'w':'e')+'-'+Math.round(z0)]);
          }
          const group=new THREE.Group();group.name='story_vault_door_roots';
          const SA=window.StoneAgeRuinScenery;
          let strands=0;
          for(const [target,amount,natural,seed] of jobs){
            const cover=await LRG.createCoverAsync({THREE,foliage:FG,target,recipes:recipesFor(amount,natural),seed:'harlyao-vault-roots-'+seed,floorY:0});
            try{SA?.compactFloorCover?.(cover.targetGrowth,1);}catch(_){} // Same ring simplification as the Hachutu temple's dense cover.
            for(const proxy of target.children)if(proxy.userData?.vaultWallProxy){proxy.geometry.dispose();proxy.material.dispose();} // Only the hidden wall stand-ins.
            if(ruin?.localeRoot!==root){cover.dispose();disposeStoryVaultRoot(group);return;} // Exited or rerolled while growing.
            cover.targetGrowth.name='story_vault_'+seed+'_roots';
            group.add(cover.targetGrowth);strands+=cover.getDiagnostics().shapeStrands||0;
          }
          // The door frame, both torn halves and all four cracked pillar halves are gripped by roots that come OUT
          // of those wall roots: LiveRootGrowth samples the grown wall vegetation as its source (growthSource),
          // grows bridging branches from it to each piece and wraps them. The real stone stays visible.
          // LiveRootGrowth wraps its targets from the inside (it was built for roots that replace hidden furniture),
          // so it gets stand-ins inflated by GRIP_PAD on every side: the wrap then lands on the visible stone face.
          const GRIP_PAD=.12,worldScale=new THREE.Vector3();
          const inflate=copy=>{copy.updateMatrixWorld(true);copy.traverse(mesh=>{
            if(!mesh.isMesh)return;
            const g=mesh.geometry.clone();g.computeBoundingBox();
            const b=g.boundingBox,c=b.getCenter(new THREE.Vector3()),size=b.getSize(new THREE.Vector3());mesh.getWorldScale(worldScale);
            const pad=axis=>(size[axis]+2*GRIP_PAD/Math.abs(worldScale[axis]||1))/Math.max(1e-4,size[axis]);
            g.translate(-c.x,-c.y,-c.z);g.scale(pad('x'),pad('y'),pad('z'));g.translate(c.x,c.y,c.z);
            mesh.geometry=g;
          });return copy;};
          const gripTarget=new THREE.Group();
          for(const mesh of breachMeshes)gripTarget.add(inflate(mesh.clone()));
          gripTarget.add(inflate(doorFrame.clone(true)));
          const wallRoots=new THREE.Group(); // Sampling view of the wall covers (shared geometry, root-space transforms).
          group.updateMatrixWorld(true);
          group.traverse(mesh=>{if(mesh.isMesh){const copy=new THREE.Mesh(mesh.geometry,mesh.material);mesh.matrixWorld.decompose(copy.position,copy.quaternion,copy.scale);wallRoots.add(copy);}});
          wallRoots.userData.generatedStrands=strands;
          const grip=await LRG.createAsync({THREE,foliage:FG,target:gripTarget,growthSource:wallRoots,
            rootFinish:CR?.FINISH||{color:rootColor,texture:'assets/textures/wibbly_surface.png'},
            recipe:{seed:'harlyao-vault-grip',floorY:0,branchCount:28,branchRadius:.09,bend:.9,arcConcavity:.5,
              targetDensity:2,strandLimit:80,targetLength:6,radius:.1,curl:1.4,shapeInset:0,volumeFillDepth:0,showGuide:false}});
          if(ruin?.localeRoot!==root){grip.dispose();disposeStoryVaultRoot(group);return;}
          grip.setProgress(1); // Fully grown: the break-in happened long ago.
          grip.group.name='story_vault_grip_roots';
          CR?.adopt?.(grip.targetGrowth);for(const branch of [...grip.branches,...grip.connectors])CR?.adopt?.(branch); // Shared material; never the hidden stone clones.
          group.add(grip.group);strands+=grip.getDiagnostics().branchCount||0;
          // The grip's own wrap stays inside the stone, so the pieces also get a visible surface wrap; the grip's
          // branches arrive from the walls into it.
          const pieceTarget=new THREE.Group();
          for(const mesh of breachMeshes)cloneAsWall(pieceTarget,mesh);
          cloneAsWall(pieceTarget,doorFrame);
          const pieces=await LRG.createCoverAsync({THREE,foliage:FG,target:pieceTarget,recipes:recipesFor(1.1,false),seed:'harlyao-vault-roots-pieces',floorY:0});
          if(ruin?.localeRoot!==root){pieces.dispose();disposeStoryVaultRoot(group);return;}
          try{SA?.compactFloorCover?.(pieces.targetGrowth,1);}catch(_){}
          pieces.targetGrowth.name='story_vault_piece_roots';group.add(pieces.targetGrowth);strands+=pieces.getDiagnostics().shapeStrands||0;
          group.traverse(node=>{node.userData.devRuinFootprintIgnore=true;node.userData.ruinNoPattern=true;});
          root.add(group);
          breach.roots={state:'ready',strands,error:null};
        }catch(error){
          breach.roots={state:'failed',strands:0,error:String(error?.message||error)};
          window.__farmLog?.('[Harlyao story vault] Door roots failed: '+breach.roots.error,'warn');
        }
      };
      const pedestal=buildProp(pedestalData,'story_vault_empty_altar',6.5,5.4,1.5,.8,1.45);

      // Borrow the generated ruin's architectural rhythm, but leave the quest's
      // two footprint lanes, interaction radius, and the entire center aisle clear.
      // Extra visual assets are optional: a missing decorative asset cannot prevent quest entry.
      const accents={passageFrames:0,pilasters:0,unlitBraziers:0,blockers:0,missing:[]};
      const staticPartBlocker=(name,part,x,z,sx,sy,sz)=>{
        const p=part.transform; // New accents use axis-aligned authored parts; no per-frame mesh bounds.
        if(!p||[p.rx,p.ry,p.rz].some(value=>Math.abs(Number(value)||0)>1e-6))return;
        const cx=x+p.x*sx,cz=z+p.z*sz,halfX=p.sx*sx/2,halfZ=p.sz*sz/2;
        const minY=(p.y-p.sy/2)*sy,maxY=(p.y+p.sy/2)*sy;
        DS.registerBlocker({id:name+'-'+part.id,scope:SCOPE,
          bounds:{minX:cx-halfX,maxX:cx+halfX,minZ:cz-halfZ,maxZ:cz+halfZ},
          blocksAt:(_x,_z,height,_record,_radius,options)=>{
            const feet=Number(options.worldY??options.y??0);
            return feet<maxY-1e-5&&feet+height>minY+1e-5;
          }});
        accents.blockers++;
      };
      const placeAccent=(data,name,x,z,sx,sy,sz)=>{
        buildProp(data,name,x,z,sx,sy,sz);
        for(const part of data.parts)staticPartBlocker(name,part,x,z,sx,sy,sz);
      };
      // The frame and altar are real stone, too, not walk-through decorations.
      for(const part of greatDoorData.parts.filter(part=>part.id!=='leaf'))
        staticPartBlocker('story_vault_shattered_great_door',part,6.5,doorZ,doorScale.x,doorScale.y,doorScale.z);
      for(const part of pedestalData.parts)
        staticPartBlocker('story_vault_empty_altar',part,6.5,5.4,1.5,.8,1.45);
      if(passageData?.parts?.length){
        const frame={...passageData,parts:passageData.parts.filter(part=>['post_left','post_right','lintel'].includes(part.id))};
        for(const z of [18.5,23.5]){
          placeAccent(frame,'story_vault_open_passage_'+z,6.5,z,1.1,wallHeight/2.4,1);
          accents.passageFrames++;
        } // Posts sit mostly inside the sidewalls, and the overhead lintels meet the ceiling.
      }else accents.missing.push('ruinPassageDoor');
      if(pillarData?.parts?.length){
        for(const x of [2.04,10.96])for(const z of [5.5,10.5]){
          placeAccent(pillarData,'story_vault_chamber_pilaster_'+x+'_'+z,x,z,.76,wallHeight/2.57,.85);
          accents.pilasters++;
        } // Recessed supports articulate the chamber perimeter without crowding the altar.
      }else accents.missing.push('ruinTargetPillar');
      if(brazierData?.parts?.length){
        for(const x of [4,9]){
          placeAccent(brazierData,'story_vault_unlit_brazier_'+x,x,4.25,1,1,1);
          accents.unlitBraziers++;
        } // Empty, cold standing braziers; no new flames, light sources, or puzzle interactions.
      }else accents.missing.push('ruinStandingBrazier');

      const footprintOwners = []; // Static trail uses two shared materials, one for each authored foot.
      const footSides=['left','right'];
      const footprintMaterials=Object.fromEntries(footSides.map(side=>[side,new THREE.MeshBasicMaterial({
        color:0x080808,transparent:true,opacity:0,depthWrite:false,side:THREE.DoubleSide,
        polygonOffset:true,polygonOffsetFactor:-3})])); // Invisible until each alpha mask is ready.
      const footprintGeometry = new THREE.PlaneGeometry(.42,.42); // Both authored PNGs are square; do not stretch the toe proportions.
      const footprintAssets=Object.fromEntries(footSides.map(side=>[side,{path:'assets/textures/decals/footprint_hachutu-'+side+'.png',
        count:0,ready:false,error:null}])); // Per-side mobile diagnostics expose loading failures without a console.
      function addPrint(centerX,z,yaw,index) {
        const side=footSides[index%2]; // Alternate continuously even when the ancient visitor turns around.
        const localStep=side==='left'?-.14:.14;
        const x=centerX+localStep*Math.cos(yaw); // Local left/right reverses in world X when facing +Z.
        const pivot = new THREE.Group(); // Image top/toes point toward -Z at yaw zero.
        pivot.name='hachutu_bird_footprint_'+(index+1);pivot.position.set(x,.025,z);pivot.rotation.y=yaw;
        pivot.userData.footprintSide=side;
        const decal = new THREE.Mesh(footprintGeometry,footprintMaterials[side]);
        decal.rotation.x=-Math.PI/2;decal.renderOrder=3;pivot.add(decal);root.add(pivot);
        footprintOwners.push(pivot);footprintAssets[side].count++;
      }
      let footIndex=0;
      for (let i=0;i<33;i++) {
        const z=26.9-(26.9-6.45)*i/32; // End at the accessible front of the empty altar.
        addPrint(6.04,z,0,footIndex++);
      }
      for (let i=0;i<33;i++) {
        const z=6.45+(26.9-6.45)*i/32;
        addPrint(6.95,z,Math.PI,footIndex++);
      }
      function loadFootprint(side){
        const asset=footprintAssets[side],material=footprintMaterials[side];
        const decalImage=new Image();
        const fail=error=>{
          if(ruin?.localeRoot!==root)return;
          asset.error=asset.path+': '+error;
          ruin.storyVaultDecalError=footSides.map(key=>footprintAssets[key].error).filter(Boolean).join('; ');
        };
        decalImage.onload=()=>{
          if(ruin?.localeRoot!==root)return; // Exited/rerolled vaults must never receive stale textures.
          try{
            // The authored PNGs are already dark ink on transparency: use them directly. No canvas pixel
            // read (getImageData), which a cross-origin or file:// page refuses, leaving the prints invisible.
            const texture=new THREE.Texture(decalImage);
            texture.colorSpace=THREE.SRGBColorSpace;texture.needsUpdate=true;
            material.map=texture;material.opacity=.92;material.needsUpdate=true;
            asset.ready=true;
            ruin.storyVaultDecalReady=footSides.every(key=>footprintAssets[key].ready);
          }catch(error){fail(error.message||String(error));}
        };
        decalImage.onerror=()=>fail('failed to load');
        decalImage.src=asset.path;
      }
      const spawn={x:6.5,z:26.6}; // Same playable entrance as the fixed map exit.
      const floor=[...walkable].map(key=>key.split(',').map(Number));
      const exits=[{id:'exit_story_harlyao_vault',label:'Climb out of the vault',tiles:[[6,27]],targetMap:'',spawnCol:0,spawnRow:0}];
      const mapData={schema:'hobunji_building_interior.v1',id:MAP_ID,name:generationLabel,cols,rows,
        floor,exits,colliders:[],furniture:[],vendorZones:[],wallStyle:'cavern',devSessionOnly:true,storyVault:true};
      const rec={scene,grid,cols,rows,mapData,wallStyle:'cavern',floorSet:walkable,exits,
        spawn,localeRoot:root,particleRoot:particles,occlusionMeshes,ceilingMesh,
        ceilingY:wallHeight,ceilingCellCount:walkable.size};
      buildingScenes.set(MAP_ID,rec);
      const controls=[{kind:'story-vault-pedestal',label:'Investigate the empty pedestal',touchIcon:'🔎',
        object:pedestal,promptRoot:pedestal,point:{x:6.5,y:.8,z:5.4},range:1.8,priority:110,
        onPress:()=>window.DelversGuild?.playVaultInvestigation?.()}, // Reuses the ordinary aimed ruin interaction prompt.
        {kind:'exit',object:null,label:'Climb out of the vault',point:{x:spawn.x,y:0,z:spawn.z},onPress:leaveRuin}]; // Point exit at the entry, like generated ruins.
      const noPuzzles={syncPressurePlates(){},tickRuntime(){},applyProgress(){}}; // Parent frame's mechanism scheduler expects a V50-like adapter.
      ruin={seed:0,theme:'hronal',specialBoss:false,storyVault:true,ruinName:generationLabel,
        sourceSeed:'story-vault-fixed',requestedSeed:0,meta:{rooms:[{name:'hallway'},{name:'empty vault'}]},
        puzzleOptions:{},puzzleGeneration:{},api:noPuzzles,...rec,controls,mechanisms:new Map(),activators:[],
        pressurePlateRoots:[],mechanismSignalRoots:[],pushBlocks:[],transitDoors:[],transitDoorStates:[],
        supportY:0,supportId:null,falling:null,solvability:{ok:true,story:true},storyVaultDecalReady:false,
        storyVaultFootprintCount:footprintOwners.length,storyVaultFootprintAssets:footprintAssets, // Mobile diagnostics expose the fixed trail and shared visual assets.
        storyVaultVisuals:{stoneTexture:'carved_smooth.png',floorCells:walkable.size,wallRuns:runs.length,
          ceilingY:wallHeight,furniture:['ruinGreatDoor','ruinDisplayPedestal',
            'ruinPassageDoor','ruinTargetPillar','ruinStandingBrazier'],wallPatterns:false,accents,breach},
        lastAcceptedPx:{x:spawn.x*deps.TILE,y:spawn.z*deps.TILE},
        lastSafePx:{x:spawn.x*deps.TILE,y:spawn.z*deps.TILE}};
      pendingRoot=null; // The completed runtime now owns the static geometry.
      for(const side of footSides)loadFootprint(side);
      // Deliberately NOT a dungeon: no shaft hub, wings, puzzles or enemies are attached. The vault is only
      // Harlyao ruin architecture: a hall, the shattered Great Door, Hachutu footprints and the empty pedestal.
      generationMark('story-vault-entering');
      await enterRuin(()=>deps.getCurrentArea?.()===sourceArea&&window.DelversGuild?.hasTalisman?.()&&
        ['search','report'].includes(window.DelversGuild?.vaultPhase?.())&&(!options.canEnter||options.canEnter()));
      generationMark('entered');updateBadge();
      deps.showToast?.('A ruined entrance leads to a silent, empty Harlyao vault.', true);
      growDoorRoots(); // Last: every stone piece, footprint and entry pass is final before the roots grow over them.
      return true;
    } catch(error) {
      console.error('[Harlyao story vault]',error);
      generationMark('story-vault-failed-'+String(error?.message||error).slice(0,80));
      if(pendingRoot)disposeStoryVaultRoot(pendingRoot);
      deps.showToast?.('Could not enter the hidden vault: '+error.message,false);
      clearRuntime(true);
      return false;
    }
  }

  function attachShaftHub(rec,seed,{preplanned=null,nativeFloors=[]}={}){
    // One physical entrance passage, never an interaction that moves the player.
    // RuinShaftConnector consumes the existing 2D layout, and RuinLayerPlan
    // reserves aligned 2D floor layers around the octagonal shared-room anchor.
    const connector=window.RuinShaftConnector;
    if(!connector?.connect)throw new Error('Physical shaft connector is not loaded.');
    const linked=connector.connect({
      rec,ruin,seed,meta:ruin.meta,pad:{x:entryPadX,z:entryPadZ},tileScale:RUIN_TILE_SCALE,THREE,makeTile,
      DynamicSurfaces:DS,ShaftHub:window.ShaftHub,ClimbSurfaces:window.ClimbSurfaces,
      DevRandomRuin:window.DevRandomRuin,TileOccupancy,
      RuinLayerPlan:window.RuinLayerPlan,RuinShaftCorridor:window.RuinShaftCorridor,
      RuinLayerPlayable:window.RuinLayerPlayable,RuinLayerChallenges:window.RuinLayerChallenges,RuinLayerDefense:window.RuinLayerDefense,
      RuinV50NativeFloors:window.RuinV50NativeFloors,preplanned,nativeFloors,
      prepareMaterials:applyUnlitRuinMaterials,CellGrid3D:window.CellGrid3D,
      getPlayerPosition:()=>({x:deps.player.x/deps.TILE,z:deps.player.y/deps.TILE}),
      getPlayerY:()=>ruin.supportY,
      showToast:(message,ok)=>deps.showToast?.(message,ok),
      onStateChange:()=>updateBadge(),
    });
    ruin.shaftConnector=linked; // Exposed to in-game diagnostics and cleaned through shaftConnectorCleanup on reroll.
    if(nativeFloors.length){
      if(typeof ruin.api?.registerDetachedCubeRoots!=='function')throw new Error('The V50 entrance-floor linked-cube solver cannot be reattached.');
      ruin.v50EntryCubeRelease=ruin.api.registerDetachedCubeRoots(ruin.localeRoot); // Authoring upper floors cleared V50's global cube registry: restore the entrance-floor actors after all generation.
    }
  }

  async function generateShaftTestImpl(){
    if(!devModeEnabled()||!deps||!buildingScenes||!window.ShaftHub)return false;
    const hub=window.ShaftHub.compose({seed:randomSeed(),landings:true}); // Standalone scene keeps the V50 floor and walls out of the shaft.
    if(!hub.ok){deps.showToast?.('Shaft layout failed its reachability check.',false);return false;}
    if(deps.getCurrentArea?.()!==MAP_ID)returnAnchor={area:deps.getCurrentArea?.(),x:deps.player.x,y:deps.player.y};
    clearRuntime(true);
    generationLabel='Shaft Hub (Dev)';
    floorHeights.clear();floorCellSize=1;
    const {cols,rows,entrance}=hub;
    const scene=new THREE.Scene(),localeRoot=new THREE.Group(),particleRoot=new THREE.Group(); // Standard interior scene and lifecycle.
    scene.name=MAP_ID;scene.background=new THREE.Color('#171614');scene.add(localeRoot,particleRoot);
    const grid=Array.from({length:rows},()=>Array.from({length:cols},()=>makeTile(true))); // Ground movement can propose any cell. The shaft's current elevation supplies wall collision.
    const floorSet=new Set(); // Legacy map display shows the ground footprint.
    for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)if(hub.grid.canStand(c,r,0))floorSet.add(c+','+r);
    const spawn={x:entrance.col+.5,z:entrance.row+.5};
    const exits=[{id:'exit_shaft_hub',label:'Leave Shaft Hub',tiles:[[entrance.col,entrance.row]],targetMap:'',spawnCol:0,spawnRow:0}];
    const mapData={schema:'hobunji_building_interior.v1',id:MAP_ID,name:generationLabel,cols,rows,
      floor:[...floorSet].map(key=>key.split(',').map(Number)),exits,colliders:[],furniture:[],vendorZones:[],devSessionOnly:true};
    const rec={scene,grid,cols,rows,mapData,spawn,floorSet,exits,localeRoot,particleRoot,occlusionMeshes:[]};
    buildingScenes.set(MAP_ID,rec);
    ruin={...rec,seed:hub.options.seed,theme:'hronal',ruinName:generationLabel,shaftTest:true,
      meta:{rooms:[{name:'Shaft Hub'}]},puzzleOptions:{},solvability:{ok:true},
      controls:[{kind:'exit',object:null,label:'Leave Shaft Hub',point:spawn,onPress:leaveRuin}],mechanisms:new Map(),activators:[],
      pressurePlateRoots:[],mechanismSignalRoots:[],transitDoorStates:[],supportY:0,supportId:null,
      api:{syncPressurePlates(){},tickRuntime(){},applyProgress(){}}};
    window.ShaftHub.mount(hub,{THREE,parent:localeRoot,ClimbSurfaces:window.ClimbSurfaces,DynamicSurfaces:DS,DevRandomRuin:window.DevRandomRuin});
    await enterRuin();
    updateBadge();
    return true;
  }

  // Player-facing dungeon title. Boss tombs and dev labs keep their authored
  // names; ordinary site ruins get a stable seeded epithet + their tradition.
  const RUIN_EPITHETS = Object.freeze(['Sunken Halls','Hollow Vaults','Silent Galleries','Buried Cloister','Shattered Sanctum','Echoing Deep','Forgotten Crypt','Ashen Stair','Drowned Chambers','Lantern Hold']);
  // Every ruin is "<crypt word> of <its lich>": the lich is rolled from the site seed, so the title and the lich that rises in
  // the sanctum are the same person.
  const CRYPT_WORDS = Object.freeze(['Tomb','Crypt','Grave','Resting Place','Barrow','Sepulchre','Mausoleum','Catacomb','Last Rest','Ossuary','Burial Hall','Final Rest']);
  function ruinLichName(seed, specialDef) {
    if (specialDef?.name) return specialDef.name; // Named guardian keeps its authored name and epithet.
    const gen = window.SCRATCHBONES_NAME_GENERATOR;
    if (typeof gen?.generateHarlyaoName !== 'function') return null;
    let n = 0; const rng = () => moduleRoll(seed, (0x1c4a0000 + (n++) * 7919) >>> 0);
    const given = gen.generateHarlyaoName(rng);
    const surname = typeof gen.generateHarlyaoSurname === 'function' ? gen.generateHarlyaoSurname(rng, given) : '';
    return surname ? given + ' ' + surname : given;
  }
  function ruinTitleFor(seed, lichName) {
    if (!lichName) return null;
    return CRYPT_WORDS[Math.floor(moduleRoll(seed, 0x7171) * CRYPT_WORDS.length) % CRYPT_WORDS.length] + ' of ' + lichName;
  }
  function arrivalTitle(entry) {
    if (!entry) return '';
    if (entry.lichName && entry.ruinName) return entry.ruinName;
    if (entry.storyVault || entry.specialBoss || /\(Dev\)/.test(String(entry.ruinName || ''))) return entry.ruinName || '';
    const theme = String(entry.theme || '').trim();
    const tradition = theme ? theme.charAt(0).toUpperCase() + theme.slice(1) : '';
    const epithet = RUIN_EPITHETS[Math.floor(moduleRoll(entry.seed, 0x7171) * RUIN_EPITHETS.length) % RUIN_EPITHETS.length];
    return tradition ? `${epithet} of ${tradition}` : (entry.ruinName || epithet);
  }

  // Solid stone the camera boom must not pass through. Raised daises and push
  // blocks count too: the camera used to sink through a raised dais and hide
  // the player behind it.
  function isCameraStructural(mesh,stopAt){
    if(!mesh?.isMesh)return false;
    for(let node=mesh;node;node=node.parent){
      const d=node.userData||{},role=String(d.interiorRuinRole||'');
      if(d.cameraObstacle||d.ruinInteriorWall||d.archFootprint||d.transitDoor||d.squarePillarHousing||d.movingDaisPlatform||d.pushable||/ceiling support pillar|doorway flank pillar/i.test(role))return true;
      if(node===stopAt)break;
    }
    return false;
  }
  // Upper shaft stories (layer wings + native V50 floors) mount after the
  // ground record is registered, so their walls never reached the camera
  // boom and the camera clipped through every upstairs wall. Gates are left
  // out on purpose: r128 raycasts ignore visibility, so an opened (hidden)
  // gate would still push the camera in.
  const UPPER_WALL_NAME=/(^|-)walls$|^wing-feature-wall$|-wall-(ns|ew)$|^native-v50-corridor-(north-south|east-west)-\d+$/;
  function registerUpperStoryCameraObstacles(owner){
    const occlusion=owner?.occlusionMeshes;
    if(!Array.isArray(occlusion)||!owner.scene)return 0;
    const known=new Set(occlusion);let added=0;
    const visit=node=>{
      if(node===owner.localeRoot)return; // Ground floor was classified when the record was built (and pruned by stone-age/root passes since).
      if(node.isMesh&&!known.has(node)&&(UPPER_WALL_NAME.test(String(node.name||''))||isCameraStructural(node,owner.scene))){occlusion.push(node);known.add(node);added++;}
      for(const child of node.children||[])visit(child);
    };
    visit(owner.scene);
    owner.upperStoryCameraObstacles=added;
    return added;
  }

  function updateRuinFloorShellBacking(owner) {
    const repair=owner?.floorShellRepair;
    if(!repair?.object)return 0;
    const matrix=new THREE.Matrix4(); // Used to repack supported V50 cells whenever a generated puzzle opens a real pit.
    let count=0;
    for(const [key,y] of floorHeights){
      const [c,r]=key.split(',').map(Number);
      if(!Number.isFinite(c)||!Number.isFinite(r)||!Number.isFinite(y))continue;
      const x=entryPadX+(c+.5)*floorCellSize,z=entryPadZ+(r+.5)*floorCellSize; // Each cell center determines whether a pit owns this visual backing tile.
      if((owner.floorShellCutouts||[]).some(pit=>x>pit.minX+.01&&x<pit.maxX-.01&&z>pit.minZ+.01&&z<pit.maxZ-.01))continue;
      matrix.makeTranslation(x,y-.025,z);
      repair.object.setMatrixAt(count++,matrix);
    }
    repair.object.count=count;repair.object.instanceMatrix.needsUpdate=true;
    repair.count=count; // Mobile getState exposes the number of visible repaired cells, excluding intentional holes.
    return count;
  }

  function excludeFloorShellArea(bounds) {
    if(!ruin?.scene||!bounds||![bounds.minX,bounds.maxX,bounds.minZ,bounds.maxZ].every(Number.isFinite)
      ||bounds.maxX<=bounds.minX||bounds.maxZ<=bounds.minZ)return false;
    const cutout={minX:bounds.minX,maxX:bounds.maxX,minZ:bounds.minZ,maxZ:bounds.maxZ}; // Saved on this ruin so masks work whether the puzzle registers before or after enterRuin.
    (ruin.floorShellCutouts??=[]).push(cutout);
    updateRuinFloorShellBacking(ruin);
    return true;
  }

  function repairRuinFloorShell(owner) {
    if (!owner?.scene || !floorHeights.size || !THREE?.InstancedMesh) return 0;
    if (owner.floorShellRepair) return owner.floorShellRepair.count; // Each generated ruin receives one visual backing, not another on re-entry.
    const stone=window.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',
      materialFillMode:'never',color:'#7a746b',
    }) || new THREE.MeshBasicMaterial({color:0x7a746b,side:THREE.DoubleSide}); // The existing V50 wall material is reused for supported floor gaps.
    stone.side=THREE.DoubleSide;
    const geometry=new THREE.PlaneGeometry(floorCellSize,floorCellSize);
    geometry.rotateX(-Math.PI/2);
    const backing=new THREE.InstancedMesh(geometry,stone,floorHeights.size);
    backing.name='ruin-supported-floor-gap-backing';
    backing.userData.hobunjiGroundTopFacesOnly=true; // The repair participates in the same-height held-object floor replay.
    backing.userData.devRuinFootprintIgnore=true; // Visual repair cannot create support/collision; DynamicSurfaces and rope-pit cutouts remain authoritative.
    backing.raycast=()=>{};
    // The backing's instance positions are in world coordinates, far from its origin.
    // Its cached all-instance sphere refreshes after every puzzle-driven repack.
    if(window.InstancedMeshBounds?.tag)window.InstancedMeshBounds.tag(backing,{track:false});
    else backing.frustumCulled=false;
    owner.scene.add(backing);
    owner.floorShellRepair={object:backing,count:0}; // Repacked after creation and when a puzzle cuts new floor holes.
    const count=updateRuinFloorShellBacking(owner); // Populate the actual instance matrices before priming their bound.
    window.InstancedMeshBounds?.localSphere?.(backing); // Keep the initial full-cell scan inside the arrival transition.
    return count;
  }

  function enterRuin(canEnter) {
    const entering=ruin;
    return runSceneTransition(()=>{
      // A completed generate now awaits this callback, but keep the identity guard
      // so an explicit clear/leave during a transition cannot warp into stale data.
      if(!entering||ruin!==entering)return;
      if(canEnter&&!canEnter())throw new Error('The player left the cave entrance.'); // Revalidate at the actual scene-switch midpoint, including transition fallback.
      for(const o of playerSceneObjects()) detach(o);
      deps.setCurrentArea(MAP_ID); deps.setCurrentBuildingMapId?.(MAP_ID);
      window.SkeeriRuins?.prewarm?.()?.catch?.(error => window.__farmLog?.('[skeeri] ruin-entry appearance prewarm failed: '+String(error?.message||error),'warn')); // Start shared pose/eye/fur-pattern artwork immediately; never hold the scene transition on texture I/O.
       window.LocationArrival?.announce?.(arrivalTitle(entering), {area:MAP_ID}); // Every ruin gets the cave/camp arrival banner (a dungeon title card), not only boss tombs.
      deps.player.x=entering.spawn.x*deps.TILE; deps.player.y=entering.spawn.z*deps.TILE; deps.player.vx=0;deps.player.vy=0;
      movePlayerObjectsTo(entering.scene);
      repairRuinFloorShell(entering); // Seal only known walkable V50 floor cells; intentionally missing puzzle/shaft cells stay open.
      const s=DS.sampleSupport(entering.spawn.x,entering.spawn.z,{minY:-4,maxY:5,pad:.02}); entering.supportId=s?.id||null;entering.supportY=s?.y||0;
      const entranceExit=entering.controls?.find(control=>control.kind==='exit'); // Anchor the exit to the sampled entrance support, not an assumed zero floor.
      if(entranceExit){
        entranceExit.floorY=entering.supportY;
        entranceExit.point={...entranceExit.point,y:entering.supportY};
      }
      entering.lastAcceptedPx={x:deps.player.x,y:deps.player.y}; entering.lastSafePx={...entering.lastAcceptedPx};
      syncRuinPresentationHeight(entering.supportY);
      deps._snapCameraTarget?.(); deps.refreshActionBar?.(); deps.closeMenu?.();
      refreshPuzzleLabMenu();
    });
  }

  function leaveRuin() {
    if (deps?.getCurrentArea?.()!==MAP_ID) return;
    const leaving=ruin;
    const relocated=leaving?.storyVault ? window.RuinSites?.storyVaultSite?.('map_western_slope') : null; // The unique quest vault moves with Tothal.
    const shiftedTomb=leaving?.storyVault ? null : window.RuinSites?.relocatedReturnAnchor?.(); // Named Lich ruins also move, but keep their original interior.
    const back=relocated
      ? {area:relocated.zoneId,x:(relocated.col+.5)*deps.TILE,y:(relocated.row+1.5)*deps.TILE}
      : shiftedTomb||returnAnchor||{area:'farm',x:(deps.COLS/2)*deps.TILE,y:(deps.ROWS/2)*deps.TILE};
    return runSceneTransition(()=>{
      if(!leaving||ruin!==leaving)return;
      for(const o of playerSceneObjects()) detach(o);
      deps.setCurrentArea(back.area); deps.setCurrentBuildingMapId?.(deps._isBuildingArea?.(back.area)?back.area:null);
      deps.player.x=back.x; deps.player.y=back.y; deps.player.vx=0;deps.player.vy=0;
      let target=deps.getActiveScene?.(); if(!target&&deps._isZoneArea?.(back.area)) target=deps.buildZoneScene?.(back.area)?.scene;
      clearRuinPresentationHeight();
      movePlayerObjectsTo(target); deps._snapCameraTarget?.(); deps.refreshActionBar?.();
      clearRuntime(true); returnAnchor=null; deps.showToast?.(generationLabel?'You step back out of the ruin.':'Left Random Test Ruin.',true);
      window.RuinSites?.onRuinLeft?.();
    });
  }

  // Leaves through a caller-supplied destination instead of the entrance
  // anchor (js/ruin-sites.js: the exit ladder surfaces somewhere random).
  // `enter` must put the player into a built zone (game.js enterZone).
  function exitTo(enter) {
    if (!ruin || deps.getCurrentArea?.()!==MAP_ID) return;
    const leaving=ruin;
    return runSceneTransition(()=>{
      if(!leaving||ruin!==leaving)return;
      clearRuinPresentationHeight();
      Promise.resolve(enter()).finally(()=>{ // enterZone may wait on an in-flight Tothal Shift; keep the ruin intact until the player has actually left it.
        if(ruin===leaving)clearRuntime(true);
        returnAnchor=null;
        deps._snapCameraTarget?.(); deps.refreshActionBar?.();
      });
    });
  }

  function disposeStoryVaultRoot(root){
    const geometries=new Set(),materials=new Set(),textures=new Set(); // Deduplicate shared static resources, including during a partial build failure.
    root.traverse(node=>{
      if(node.geometry)geometries.add(node.geometry);
      for(const material of Array.isArray(node.material)?node.material:[node.material])if(material)materials.add(material);
    });
    for(const geo of geometries)geo.dispose?.();
    for(const material of materials){
      if(material.map&&!material.map.userData?.furnitureShared)textures.add(material.map);
      material.dispose?.();
    }
    for(const texture of textures)texture.dispose?.();
    detach(root);
  }

  function clearRuntime(removeMap=true) {
    if(ruin){deps?.cancelRuinSeat?.();window.RuinStoneBenches?.clearScene?.(ruin.scene);} // Retire named seats and collisions before replacing the active occupancy model.
    if(ruin?.scene)window.HeldObjectRenderOrder?.forgetScene?.(ruin.scene); // Drop registered ruin geometry before any of its roots detach.
    if(ruin?.singleRoomTrial)window.DevRandomRuinSimplePuzzles?.clear?.(); // Release the old lab's rope, fire and encounter state before rebuilding its scene.
    window.RuinEncounters?.clearScope?.(MAP_ID); // No statue encounter or enemy survives a regenerated map.
    window.HangingRopes?.clearScope?.(MAP_ID); // Disarm attached bombs and remove hanging rope visuals.
    window.FurniturePuzzleRuntime?.clearMap?.(MAP_ID); // The map ID is reused on reroll: release authored support, inputs and pending animations before scene disposal.
    for(const burden of window.Shattercasks?.activeBurdenRecords?.(MAP_ID)||[])window.Shattercasks?.discardBurden?.(burden); // The reusable map must never inherit loose bombs or statues from an old scene.
    for(const shaft of ruin?.shaftGrids?.values()||[])shaft.dispose();
    if(ruin?.floorShellRepair){
      const backing=ruin.floorShellRepair.object; // Backing is runtime-owned, unlike the reusable V50 generator's source meshes.
      detach(backing);backing.geometry?.dispose?.();backing.material?.dispose?.();
      ruin.floorShellRepair=null;
    }
    ruin?.v50EntryCubeRelease?.(); // Release entrance-floor V50 puzzle solvers before regenerating the shared iframe.
    ruin?.shaftConnectorCleanup?.(); // Corridor stone, side walls, native V50 story meshes and support scopes do not survive regeneration.
    if(ruin?.nativeV50Pending?.length&&!ruin.nativeV50Runtime){
      for(const item of ruin.nativeV50Pending){
        for(const source of [item.roots?.localeRoot,item.roots?.particleRoot]){
          const geometries=new Set(),materials=new Set(); // Aborted generator snapshots have no scene owner yet.
          source?.traverse?.(node=>{
            if(node.geometry)geometries.add(node.geometry);
            for(const mat of Array.isArray(node.material)?node.material:[node.material])if(mat)materials.add(mat);
          });
          for(const geo of geometries)geo.dispose?.();
          for(const mat of materials)mat.dispose?.();
        }
      }
    }
    ruin?.rootGrowthAbort?.abort();for(const binding of ruin?.rootGrowthBindings||[])binding.dispose();
    ruin?.stoneAgeAbort?.abort();ruin?.stoneAgeScenery?.cover?.dispose();ruin?.stoneAgeScenery?.dispose(); // Restore native V50 visibility before the hidden generator reclaims its preview roots.
    ruin?.occupancy?.destroy?.();
    if(ruin?.storyVault && ruin.localeRoot)disposeStoryVaultRoot(ruin.localeRoot);
    DS.clearScope(SCOPE);
    if(ruin){detach(ruin.localeRoot);detach(ruin.particleRoot);detach(ruin.ceilingMesh);if(!ruin.storyVault)ruin.ceilingMesh?.geometry?.dispose?.();} if(removeMap) buildingScenes?.delete(MAP_ID);
    ruin=null;
    refreshPuzzleLabMenu();
    clearRuinPresentationHeight();
    // A reroll deliberately keeps the hidden V50 realm alive. Its API's
    // restorePreviewRoots() reclaims these detached roots before rebuilding,
    // preserving exact prototype caches and preventing repeated iframe/CDN boot.
    if(removeMap) removeGeneratorFrame();
    const badge=document.getElementById('devRandomRuinBadge');
    if(badge){
      badge.style.display='none';
      badge._ruinDebugBadgeParts=null; // A reroll starts fresh; no old subsystem diagnostics survive into a new map.
      badge.textContent='';
      badge.dataset.ruinBadgeExpanded='0';
      badge.style.maxHeight='3.8em';
      badge.style.overflowY='hidden';
      badge.setAttribute('aria-expanded','false');
    }
  }

  function registerShaftGrid(scope,grid,dispose,contains=null,flightShell=null){
    // contains selects the real footprint of a stacked wing, rather than
    // treating its whole rectangular voxel allocation as a playable room.
    if(ruin)(ruin.shaftGrids??=new Map()).set(scope,{grid,dispose,contains,flightShell});
  }

  function shaftSegmentHit(start,end,radius,intersect){
    if(!ruin?.shaftGrids?.size||deps.getCurrentArea?.()!==MAP_ID)return null;
    let first=null; // Earliest solid voxel across mounted shafts.
    for(const {grid} of ruin.shaftGrids.values()){
      const t=grid.solidSegmentHit(start,end,radius,intersect);
      if(t!==null&&(first===null||t<first))first=t;
    }
    return first;
  }

  function shaftAt(x,z,referenceY=0){
    // Reuse the pure tested selector instead of duplicating 3D wing overlap
    // logic in this 2D interior adapter. The shaft retains precedence at ports.
    const grid=window.RuinLayerPlayable?.selectGrid?.(ruin?.shaftGrids,x,z,referenceY)||null;
    // A wing whose floor is more than a level above the actor is overhead, not underfoot. Treating it as the
    // collision owner makes every cell below its bedrock read as solid: an invisible tile-sized wall that
    // snaps the player back to spawn.
    if(grid&&Number.isFinite(Number(referenceY))&&grid.yToLevel(Number(referenceY)+1e-5)<-1)return null;
    return grid;
  }

  function shaftActorFloor(actor,x,z,maxDrop=1){
    if(!ruin?.shaftGrids?.size||deps.getCurrentArea?.()!==MAP_ID)return undefined;
    const source=actor?.shaftSupportY??actor?.surfaceYOverride?.()??actor?.supportY;
    const ref=Number.isFinite(Number(source))&&source!==null?Number(source):0; // Actor's own elevation selects between superimposed stories.
    if(Number.isFinite(DS.pointInPit?.(x,z,0,ref)?.record?.storyY))return null; // Do not let implicit voxel bedrock bridge a rope-wing opening.
    const grid=shaftAt(x,z,ref); // No stacked floor here means ordinary movement owns this tile.
    if(!grid)return undefined;
    const col=grid.xToCol(x),row=grid.zToRow(z),level=grid.yToLevel(ref+1e-5);
    const floor=grid.walkDestinationLevel(col,row,level,{maxDrop});
    return floor<0?null:grid.levelToY(floor);
  }

  const SHAFT_BODY_HEIGHT = 1.25; // Used by the shared area-footprint movement check for rolls, lunges and ordinary walking.
  const SHAFT_FLIGHT_RADIUS = 0.16; // Used by Skeeri flight sweeps so their wings cannot skim through masonry at voxel edges.
  function shaftVoxelBlocksAt(x,z,half,minY,maxY,flight=false){
    if(!ruin?.shaftGrids?.size||deps.getCurrentArea?.()!==MAP_ID)return false;
    if(![x,z,half,minY,maxY].every(Number.isFinite)||minY>maxY)return false;
    const h=Math.max(.005,half); // Tested horizontal body extent, not a center-point-only wall probe.
    const selected=window.RuinLayerPlayable?.selectGrid?.(ruin.shaftGrids,x,z,(minY+maxY)*.5)||null;
    // Flight may intersect a lower wall while an overlapping higher wing has the
    // nearer baseY. Inspect all physical wing slices; only the real shaft hub
    // retains priority at its shared portal.
    const owner=flight&&selected!==ruin.shaftGrids.get('shaft-hub')?.grid?null:selected;
    // Two independently mounted grids overlap at the shaft/wing portal. Only the selected
    // physical owner may block that shared aperture; the other grid's unopened border
    // would otherwise create an invisible F2 wall despite a genuinely carved corridor.
    // At coordinates with NO walkable owner, inspect all stone grids, including border
    // voxels outside their contains() masks: a solid side wall must still stop lunges.
    for(const {grid:g} of ruin.shaftGrids.values()){
      if(!g||(owner&&g!==owner))continue;
      const c0=Math.max(0,g.xToCol(x-h+.00001)),c1=Math.min(g.cols-1,g.xToCol(x+h-.00001));
      const r0=Math.max(0,g.zToRow(z-h+.00001)),r1=Math.min(g.rows-1,g.zToRow(z+h-.00001));
      const l0=Math.max(0,g.yToLevel(minY+.00001)),l1=Math.min(g.levels-1,g.yToLevel(maxY-.00001));
      if(c0>c1||r0>r1||l0>l1)continue; // Do not mistake an overhead wing's implicit bedrock for a wall below it.
      for(let c=c0;c<=c1;c++)for(let r=r0;r<=r1;r++){
        // Wall-border voxels lie outside the walkable contains() mask: collision must test the actual stone cells.
        // Other floor allocations default to AIR, and the Y band keeps stacked stories independent.
        for(let l=l0;l<=l1;l++)if(g.isSolid(c,r,l))return true;
      }
    }
    return false;
  }
  function shaftBodyBlocksAtFeet(x,z,half=.2,feetY=0) {
    const radius=Math.max(.025,Number(half)||0),feet=Number(feetY); // The same complete body volume used by heightless walking and dodging.
    return Number.isFinite(feet)&&shaftVoxelBlocksAt(x,z,radius,feet+.055,feet+SHAFT_BODY_HEIGHT);
  }
  function shaftBodyBlocksAt(x,z,half=.2,worldY=null){
    const radius=Math.max(.025,Number(half)||0); // A shared occupancy caller supplies this horizontal radius in world tiles.
    const explicitY=worldY!=null?Number(worldY):NaN; // Only projectiles and other height-aware probes pass a world height.
    if(Number.isFinite(explicitY))return shaftVoxelBlocksAt(x,z,radius,explicitY-radius,explicitY+radius); // Test the actual shot/point volume, not a phantom full-height player.
    const playerFeet=ruin?.supportY; // Heightless movement (walk, dodge, lunge) uses the current shaft support story.
    const airborneFeet=deps.player?._freeJump ? Number(deps.player.physicalFeetY) : NaN; // Heightless jump motion still uses the airborne player's real feet.
    const feet=Number.isFinite(airborneFeet)?airborneFeet:Number.isFinite(playerFeet)?playerFeet:0;
    return shaftBodyBlocksAtFeet(x,z,radius,feet);
  }
  // Horizontal wing faces are not voxel layers: the deck is at baseY and the roof
  // is at the authored wall height. Keep these exact planes separate from walking
  // occupancy so rope pits remain open and no fictitious headroom is consumed.
  function flightMaskTouches(cells,x,z,radius){
    if(!cells)return false;
    for(let c=Math.floor(x-radius);c<=Math.floor(x+radius);c++)
      for(let r=Math.floor(z-radius);r<=Math.floor(z+radius);r++)
        if(cells.has(c+','+r))return true;
    return false;
  }
  function flightShellBlocksAt(x,z,radius,y,verticalRadius){
    for(const {flightShell:shell} of ruin?.shaftGrids?.values()||[]){
      if(!shell)continue;
      if(Math.abs(y-shell.floorY)<verticalRadius&&flightMaskTouches(shell.floorCells,x,z,radius))return true;
      if(Math.abs(y-shell.ceilingY)<verticalRadius&&flightMaskTouches(shell.ceilingCells,x,z,radius))return true;
    }
    return false;
  }
  function flightLandingY(x,z,fromY){
    if(!ruin||deps.getCurrentArea?.()!==MAP_ID||![x,z,fromY].every(Number.isFinite))return null;
    // Sample only BELOW this bird, not the player's story or the highest deck overhead.
    const support=window.DynamicSurfaces?.sampleSupport?.(x,z,{maxY:fromY,pad:0});
    let best=Number.isFinite(support?.y)?support.y:null;
    for(const {flightShell:shell} of ruin.shaftGrids?.values()||[]){
      if(!shell)continue;
      for(const [y,cells] of [[shell.floorY,shell.floorCells],[shell.ceilingY,shell.ceilingCells]])
        if(y<=fromY&&(best===null||y>best)&&flightMaskTouches(cells,x,z,0))best=y;
    }
    return best;
  }

  // Skeeri flight is a volume sweep through the SAME live shaft/wing voxels that stop the player's
  // forced movement. Thin wall edges and solid 3D props must block the path as well as voxel centers.
  function flightClear(ax,ay,az,bx,by,bz,radius=SHAFT_FLIGHT_RADIUS,verticalRadius=radius){
    if(!ruin||deps.getCurrentArea?.()!==MAP_ID)return true;
    if(![ax,ay,az,bx,by,bz,radius,verticalRadius].every(Number.isFinite)||radius<=0||verticalRadius<=0)return false;
    const steps=Math.max(1,Math.ceil(Math.hypot(bx-ax,by-ay,bz-az)/Math.min(.25,2*verticalRadius,2*radius)));
    for(let i=1;i<=steps;i++){
      const t=i/steps,x=ax+(bx-ax)*t,y=ay+(by-ay)*t,z=az+(bz-az)*t;
      if(shaftVoxelBlocksAt(x,z,radius,y-verticalRadius,y+verticalRadius,true)
        ||flightShellBlocksAt(x,z,radius,y,verticalRadius)
        ||window.DevRandomRuinTileOccupancy?.solidAt?.(x,z,radius,y)
        ||window.RuinJumpShaft?.flightBlockedAt?.(x,z,radius,y,verticalRadius))return false;
    }
    return true;
  }

  function shaftCreatureCanEnter(actor,wx,wz,walkingPath=false){
    if(!ruin||deps.getCurrentArea?.()!==MAP_ID)return true;
    const x=wx/deps.TILE,z=wz/deps.TILE; // Convert game pixels to grid world coordinates.
    if(actor?.isRuinSanctumBoss){
      // Ordinary lich retreat/strafe and collision sidesteps must obey the same .32-tile body as knockback.
      // Test the short path too, so a low-FPS step cannot skip a thin wall; pathfinding queries only test their destination.
      const hasOrigin=!walkingPath&&Number.isFinite(actor.x)&&Number.isFinite(actor.y);
      const fromX=hasOrigin?actor.x/deps.TILE:x,fromZ=hasOrigin?actor.y/deps.TILE:z;
      const dx=x-fromX,dz=z-fromZ,steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.25)); // Bounded by the actual requested movement distance.
      for(let i=1;i<=steps;i++){
        const t=i/steps;
        if(window.AreaFootprintBlockers?.blocksBox(MAP_ID,fromX+dx*t,fromZ+dz*t,.32))return false;
      }
    }
    if(!ruin.shaftGrids?.size)return true;
    const floor=shaftActorFloor(actor,x,z,walkingPath?0:1);
    if(floor===null)return false;
    if(floor===undefined && actor && shaftAt(actor.x/deps.TILE,actor.y/deps.TILE,actor.shaftSupportY??actor?.surfaceYOverride?.()??0)){
      // A shaft edge may join ordinary ground, but its rock padding is not a route.
      return ruin.floorSet.has(Math.floor(x)+','+Math.floor(z));
    }
    if(floor===undefined&&ruin.floorSet?.size){
      // Ordinary ground (entrance corridor, hallways, sanctum): creatures used to be checked against NOTHING here, so they
      // walked straight through walls. Only the generated floor set is walkable; an actor that is already off it
      // (spawned on an edge, shoved) may still step anywhere so it can never be pinned.
      const tile=Math.floor(x)+','+Math.floor(z);
      const standing=actor&&Number.isFinite(actor.x)?Math.floor(actor.x/deps.TILE)+','+Math.floor(actor.y/deps.TILE):null;
      if(!ruin.floorSet.has(tile)&&(standing===null||ruin.floorSet.has(standing)))return false;
    }
    return true;
  }

  function syncShaftCreatureFloor(actor){
    if(!ruin?.shaftGrids?.size||deps.getCurrentArea?.()!==MAP_ID)return;
    const floor=shaftActorFloor(actor,actor.x/deps.TILE,actor.y/deps.TILE);
    if(floor!==null)actor.shaftSupportY=floor;
  }

  function shaftBlocks(grid,x,z,level){
    const radius=PLAYER_RADIUS; // Match the ruin body's horizontal clearance near walls.
    for(let r=grid.zToRow(z-radius);r<=grid.zToRow(z+radius);r++){
      for(let c=grid.xToCol(x-radius);c<=grid.xToCol(x+radius);c++){
        if(!grid.inBounds(c,r,0))continue; // Let an entrance connect across the edge of a mounted grid.
        if(!grid.hasHeadroom(c,r,level))return true;
      }
    }
    return false;
  }

  function positionInfo(px,py,refY=null){const x=px/deps.TILE,z=py/deps.TILE;
    // Rooms with stacked floors (shaft hubs, js/shaft-hub.js) sample relative to where the player stands: the highest surface in a fixed band would be the balcony overhead, so the floor under it could never be walked. Ordinary ruins keep the fixed band.
    const relative=Number.isFinite(refY)?DS.sampleSupport(x,z,{minY:refY-8,maxY:refY+MAX_STEP_HEIGHT+.02,pad:.02}):null;
    return{x,z,pit:DS.pointInPit(x,z,PLAYER_RADIUS*.25,Number.isFinite(refY)?refY:0),support:relative||DS.sampleSupport(x,z,{minY:-4,maxY:5,pad:.02})};} // Horizontal collision is already resolved by the ordinary registered interior grid; this helper owns only ruin-specific vertical support/pit state.
  // Jump-platform shafts: a fall is survivable. Short drops are free; longer ones
  // cost Health (never lethal) and Footing, with a camera kick.
  function applyShaftFallDamage(drop,runtime){
    const damage=Number(runtime?.fallDamageFor?.(drop))||0;
    runtime?.noteFall?.(drop);
    if(!(damage>0)||!deps?.player)return 0;
    const player=deps.player,health=Number(player.health)||0;
    const amount=Math.min(damage,Math.max(0,health-1)); // A fall from a platform never kills outright.
    window.ResourceSystem?.spendFooting?.(player,Math.min(60,18+damage),'shaft fall');
    if(amount>0)deps.damagePlayer?.(amount,undefined,undefined,0,{noStagger:true});
    window.GameFeel?.addTrauma?.(Math.min(.65,.18+damage*.02));
    return amount;
  }

  function reconcileObeliskPlayer(now,x,z){
    const obelisks=ruin.shaftObeliskRuntime; // The selected traversal owns falling between pillars; the generic 650ms fall would bypass its midair grabs.
    if(!obelisks||(!obelisks.isVoidAt(x,z)&&!ruin.obeliskFall))return false;
    const currentY=Number(ruin.supportY)||0;
    const pitFloor=obelisks.pitY;
    const currentPillar=[...obelisks.columns.values()].find(p=>
      ruin.supportId==='shaft-obelisks-'+p.id); // Scoped moving-platform ID is stable across support updates.
    if(currentPillar && !ruin.obeliskFall){
      // Carry only with the SAME column's movement. After a landing, teleport or rope ride the stored height is
      // null (Number(null) is 0: the column's whole height was added) or another column's (a fake hop up/down).
      const prior=ruin.obeliskAttachedId===currentPillar.id?ruin.obeliskAttachedY:null;
      if(Number.isFinite(prior)){
        ruin.supportY+=currentPillar.y-prior; // Carry the player exactly with the top's world Y; never apply a fake climb hop.
        syncRuinPresentationHeight(ruin.supportY);
      }
      ruin.obeliskAttachedY=currentPillar.y;ruin.obeliskAttachedId=currentPillar.id;
    }else{ruin.obeliskAttachedY=null;ruin.obeliskAttachedId=null;}
    if(!ruin.obeliskFall){
      const levelY=Number(ruin.supportY)||0;
      // A horizontal approach cannot phase through the solid side of a raised
      // column. A successful climb/mantle is processed earlier in reconcilePlayer.
      const inside=[...obelisks.columns.values()].find(p=>
        Math.abs(x-p.x)<(p.w||p.width)/2-.05&&Math.abs(z-p.z)<(p.d||p.width)/2-.05
        &&levelY<p.y-.25&&levelY>=p.baseY);
      if(inside){
        deps.player.x=ruin.lastAcceptedPx.x;deps.player.y=ruin.lastAcceptedPx.y;
        syncRuinPresentationHeight(levelY);
        return true;
      }
      const near=DS.sampleSupport(x,z,{minY:levelY-.3,maxY:levelY+MAX_STEP_HEIGHT+.02,pad:.015});
      if(near){
        ruin.supportId=near.id;ruin.supportY=near.y;
        ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
        ruin.lastSafePx={...ruin.lastAcceptedPx};
        syncRuinPresentationHeight(near.y);
        return true;
      }
      ruin.obeliskFall={y:levelY,v:0,lastMs:now,startedY:levelY}; // Gravity takes over instead of the instantaneous downward support sampler.
      ruin.supportId=null;ruin.obeliskAttachedY=null;ruin.obeliskAttachedId=null;
    }
    const fall=ruin.obeliskFall;
    const dt=clamp((now-fall.lastMs)/1000,0,.05);
    fall.lastMs=now;
    const previous=fall.y;
    const next=previous+fall.v*dt-.5*obelisks.plan.physics.gravity*dt*dt;
    fall.v-=obelisks.plan.physics.gravity*dt;
    const surface=DS.sampleSupport(x,z,{minY:pitFloor-2,maxY:previous+.05,pad:.015});
    if(surface&&next<=surface.y+.02&&previous>=surface.y-.05){
      if(obelisks.softLanding)applyShaftFallDamage(fall.startedY-surface.y,obelisks); // Jump shafts have no death pit: you land on what is below and it hurts.
      ruin.obeliskFall=null;ruin.supportId=surface.id;ruin.supportY=surface.y;
      ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
      ruin.lastSafePx={...ruin.lastAcceptedPx};
      syncRuinPresentationHeight(surface.y);return true;
    }
    // This shaft has its own gravity integrator, so it must explicitly offer
    // the same descending ladder catch as PlayerJump before dropping past a band.
    if(window.ClimbSurfaces?.tryFallGrab?.({x,z,y:next},previous)){
      ruin.obeliskFall=null;ruin.supportId=null;
      ruin.supportY=deps.player.wallClimbY; // The shared ladder pose now owns the accepted vertical height.
      ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
      ruin.lastSafePx={...ruin.lastAcceptedPx};
      syncRuinPresentationHeight(ruin.supportY);
      return true;
    }
    fall.y=next;ruin.supportY=next;
    ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
    syncRuinPresentationHeight(next);
    if(next<=pitFloor+.12){
      ruin.obeliskFall=null;ruin.supportId=null;
      if(window.PlayerDowned?.dieImmediately?.('reaching-obelisks-'+obelisks.tradition)!==true)
        window.DevRandomRuinSimplePuzzles?.respawnAtCheckpoint?.('reaching-obelisks-'+obelisks.tradition);
    }
    return true;
  }

  // When the player steps off a ruin ledge with directional input, use the
  // same gravity, steering and height-aware collision as an ordinary jump.
  // The native staged drop remains available when there is no input.
  function beginSteerableRuinFall(x,z) {
    const input=deps.getMovementInput?.()||{x:deps.player.inputX,y:deps.player.inputY};
    // Stepping off a pit column has no timed-fall fallback, so it becomes a flight even without held input.
    if(Math.hypot(Number(input.x)||0,Number(input.y)||0)<=.05&&!String(ruin.supportId||'').startsWith('ruin-side-'))return false;
    const safe=ruin.lastSafePx; // Last collision-approved floor point before the proposed step into open air.
    const flight=window.PlayerJump?.beginFlight?.({
      x,y:ruin.supportY,z,vx:0,vy:0,vz:0,
      safeX:safe?.x/deps.TILE,safeZ:safe?.y/deps.TILE,
    },{source:'ruin ledge fall',deliberate:false});
    if(!flight)return false;
    ruin.falling=null; // Do not also run the original timed fall/footing penalty.
    ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
    syncRuinPresentationHeight(flight.feetY);
    return true;
  }

  function reconcilePlayer(now){
    if(window.DevRandomRuinSimplePuzzles?.ownsPlayerMotion?.())return;
    const freeJump=deps.player?._freeJump; // Ordinary jump maintains its own physical foot height until it lands.
    if(freeJump){
      const feetY=Number(deps.player.physicalFeetY); // Same height consumed by game.js avatar rendering and PlayerJump collision.
      if(Number.isFinite(feetY)){
        const px=deps.player.x/deps.TILE,pz=deps.player.y/deps.TILE;
        if(freeJump.phase==='air'){
          ruin.airPeakY=Math.max(Number.isFinite(ruin.airPeakY)?ruin.airPeakY:feetY,feetY); // Highest point of this flight, for jump-shaft fall damage on landing.
          // Preserve native shaft geometry while ignoring ground-only support and
          // instant-pit reconciliation until the airborne feet actually land.
          const shaft=shaftAt(px,pz,feetY);
          if(shaft&&shaftBlocks(shaft,px,pz,shaft.yToLevel(feetY+1e-5))){
            deps.player.x=ruin.lastAcceptedPx.x;deps.player.y=ruin.lastAcceptedPx.y;
          }else ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
          return;
        }
        if(freeJump.phase==='supported'){
          if(Number.isFinite(ruin.airPeakY)){ // First supported frame after a flight.
            if(ruin.shaftObeliskRuntime?.softLanding)applyShaftFallDamage(ruin.airPeakY-feetY,ruin.shaftObeliskRuntime);
            ruin.airPeakY=null;
          }
          // Standing on an authored rock/table is a legitimate new elevation,
          // not a ground-level tile the V50 step-height veto should undo.
          ruin.supportY=feetY;ruin.supportId=freeJump.supportId||null;
          ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
          ruin.lastSafePx={...ruin.lastAcceptedPx};
          syncRuinPresentationHeight(feetY);
          return;
        }
      }
    }
    if(deps.player?.climbing||deps.player?.onClimbSurface){ // Scripted climbs and ClimbSurfaces wall grabs both drive the accepted height themselves.
      ruin.obeliskFall=null; // A midair grab transitions completely into the existing shared climb session.
      const climbY=Number(deps.player.onClimbSurface?deps.player.wallClimbY:deps.player.climbSurfaceY); // Used to advance the ruin's accepted-height baseline during the shared ladder animation so landing is not rejected as an oversized step.
      if(Number.isFinite(climbY)){
        ruin.supportY=climbY;
        ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
        syncRuinPresentationHeight(climbY);
      }
      return;
    }
    if(ruin.falling){
      const f=ruin.falling,t=clamp((now-f.startedAt)/FALL_MS,0,1);
      deps.player.x=f.x;deps.player.y=f.y;
      syncRuinPresentationHeight(f.landing?ruin.supportY+(f.landing.y-ruin.supportY)*t:ruin.supportY-1.8*t);
      if(t>=1){
        if(f.safe){deps.player.x=f.safe.x;deps.player.y=f.safe.y;}
        ruin.falling=null;
        const landed=f.landing?{support:f.landing}:positionInfo(deps.player.x,deps.player.y);
        ruin.supportId=landed.support?.id||null;
        ruin.supportY=landed.support?.y??0;
        ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
        ruin.lastSafePx={...ruin.lastAcceptedPx};
        syncRuinPresentationHeight(ruin.supportY);
      }
      return;
    }
    const x=deps.player.x/deps.TILE,z=deps.player.y/deps.TILE; // World position proposed by ordinary ground movement.
    if(reconcileObeliskPlayer(now,x,z))return;
    const grid=shaftAt(x,z,ruin.supportY);
    // CellGrid3D intentionally models implicit bedrock at level 0; a hole
    // carved into an elevated independent 2D layer is not represented by
    // that bedrock. The actual shaft-wing void has no rendered floor and no
    // DynamicSurfaces support, so test its height-aware fatal pit FIRST.
    // Rope flight/attached motion returns above and is handled exclusively by
    // the native V50 rope engine until a landing or failed catch occurs.
    // Treasure side rooms (js/ruin-side-treasures.js) stand columns in a death pit; the voxel grid knows neither.
    const column=DS.sampleSupport?.(x,z,{scope:'ruin-side-treasures',minY:ruin.supportY-.3,maxY:ruin.supportY+MAX_STEP_HEIGHT+.02,pad:.02});
    if(column&&!(grid&&shaftBlocks(grid,x,z,grid.yToLevel(ruin.supportY+1e-5)))){
      ruin.supportY=column.y;ruin.supportId=column.id;
      ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
      syncRuinPresentationHeight(column.y);
      return;
    }
    if(String(ruin.supportId||'').startsWith('ruin-side-')){ // Stepped off a column: fall unless real floor is level with it.
      const pit=DS.pointInPit?.(x,z,0,null)?.record,drop=pit?ruin.supportY-pit.storyY:ruin.supportY-(grid?grid.levelToY(Math.max(0,grid.floorLevelAt(grid.xToCol(x),grid.zToRow(z),grid.yToLevel(ruin.supportY+1e-5)))):ruin.supportY);
      if(drop>.3&&beginSteerableRuinFall(x,z))return;
      ruin.supportId=null;
    }
    if(window.DevRandomRuinSimplePuzzles?.isInstantDeathPit?.(x,z)||Number.isFinite(DS.pointInPit?.(x,z,0,ruin.supportY)?.record?.storyY)){
      if(window.DevRandomRuinSimplePuzzles.instantRopeChainDeath?.()===true)return;
      return; // Never allow ordinary footing damage/downed state inside a floorless rope abyss.
    }
    let info;
    if(grid){
      const level=grid.yToLevel(ruin.supportY+1e-5);
      const col=grid.xToCol(x),row=grid.zToRow(z);
      if(shaftBlocks(grid,x,z,level)){
        deps.player.x=ruin.lastAcceptedPx.x;deps.player.y=ruin.lastAcceptedPx.y;
        syncRuinPresentationHeight(ruin.supportY);
        return;
      }
      if(window.RuinV50NativeFloors?.isNativeGrid?.(grid)){ 
        // Native V50 plateaus retain their original fractional heights (0.42
        // steps), not the shaft's whole-cube floor datum. The voxel grid owns
        // the masonry walls/gates; V50's own DS heightfields own ground support.
        const support=DS.sampleSupport(x,z,{
          minY:ruin.supportY-1.25,maxY:ruin.supportY+MAX_STEP_HEIGHT+.02,pad:.02,
        });
        info={x,z,pit:!support,support:support||null};
      }else{
        const floor=grid.floorLevelAt(col,row,level);
        const floorY=floor<0?null:grid.levelToY(floor); // Plate slabs sit on top of the voxel grid's structural floor.
        const plate=floorY==null?null:DS.samplePressurePlate?.(MAP_ID,x,z,floorY,Math.max(floorY,ruin.supportY)+MAX_STEP_HEIGHT+.02);
        // A composed room's voxel floor is not the top of its real climbable brood stone.
        // Restrict this override to the brood support scope, keeping other puzzle movement rules intact.
        const brood=ruin.supportY>floorY+.35?DS.sampleSupport(x,z,{scope:'ruin-brood-climb',minY:floorY+.35,maxY:ruin.supportY+MAX_STEP_HEIGHT+.02,pad:.02}):null;
        info={x,z,pit:false,support:brood||plate||(floor<0?null:{id:`shaft:${col},${row},${floor}`,y:floorY})};
      }
    }else info=positionInfo(deps.player.x,deps.player.y,ruin.levelRelativeSupport?ruin.supportY:null);
    if(grid && info.support && ruin.supportY-info.support.y>grid.cellHeight+.02){
      if(beginSteerableRuinFall(x,z))return;
      ruin.falling={startedAt:now,x:deps.player.x,y:deps.player.y,landing:info.support};
      window.ResourceSystem?.spendFooting?.(deps.player,35,'shaft fall');
      return;
    }
    if(info.pit&&!info.support){
      if(window.DevRandomRuinSimplePuzzles?.isInstantDeathPit?.(info.x,info.z)){
        if(window.DevRandomRuinSimplePuzzles.instantRopeChainDeath?.()===true)return; // Fatal void skips downed state and respawns at the current opposing checkpoint.
        return; // No recoverable footing-fall animation is allowed in the rope-chain abyss.
      }
      if(ruin.hachutu&&window.DevHachutuRuin?.isDeadlyPit?.(info.x,info.z)){
        ruin.falling={startedAt:now,x:deps.player.x,y:deps.player.y,safe:{...ruin.lastSafePx}};
        if(window.PlayerDowned?.dieImmediately?.('hachutu-temple-abyss')!==true)deps.damagePlayer?.(999999);
        return;
      }
      if(beginSteerableRuinFall(x,z))return;
      ruin.falling={startedAt:now,x:deps.player.x,y:deps.player.y,safe:{...ruin.lastSafePx}};
      window.ResourceSystem?.spendFooting?.(deps.player,35,'test ruin fall');
      return;
    }
    const ny=info.support?.y??0,same=info.support?.id===ruin.supportId;
    if(!same&&ny-ruin.supportY>MAX_STEP_HEIGHT){
      deps.player.x=ruin.lastAcceptedPx.x;deps.player.y=ruin.lastAcceptedPx.y;
      syncRuinPresentationHeight(ruin.supportY);
      return;
    }
    ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y};
    if(!info.pit||info.support)ruin.lastSafePx={...ruin.lastAcceptedPx};
    ruin.supportId=info.support?.id||null;
    ruin.supportY=ny;
    if(info.support)syncRuinPresentationHeight(ny);
  }

  function updateTransitDoors(dt){
    const player=deps?.player&&deps?.TILE?{x:deps.player.x/deps.TILE,z:deps.player.y/deps.TILE}:null;
    for(const state of ruin.transitDoorStates||[]){
      const automatic=window.RuinRoomSystem?.mounted?.()===true;
      if(automatic){
        const near=window.RuinRoomSystem.doorNear(player,state.proximityDoor,state.target>.5,Number(ruin.supportY));
        state.target=near?1:0; // Existing occupancy and rooted stone animation retain sole ownership of closed-door blocking.
        state.openingSide=0;
      }
      state.open+=clamp(state.target-state.open,-dt*2.4,dt*2.4);
      window.RuinInteractionAudio?.watchMovement?.(state.panel,state.open); // Audible when the physical stone door starts or reverses its travel.
      if(Math.abs(state.open-state.target)<.001)state.open=state.target;
      const eased=state.open*state.open*(3-2*state.open);
      if(state.door.rootGrowthBinding)state.door.rootGrowthBinding.setProgress(state.open);
      else state.panel.position.y=state.closedY+(state.openY-state.closedY)*eased;
      if(!automatic&&state.target>.5&&state.open>.9&&player&&state.openingSide){
        const center=centerFor(state.door),signed=(state.crossingAxis==='x'?player.x-center.x:player.z-center.z);
        if(Math.sign(signed)===-state.openingSide&&Math.abs(signed)>.48){
          state.target=0; // Authored transit behavior: once the player has crossed the threshold, the plain hallway door retracts back closed behind them.
          state.openingSide=0;
        }
      }
    }
  }

  // Plates and the linked signal roots mechanisms read are fixed at generation;
  // collecting them once replaces a whole-ruin traversal every frame.
  function mechanismSignalRoots(){
    if(ruin.pressurePlateRoots)return;
    const plates=[],signals=new Set();
    ruin.localeRoot.traverse(o=>{const u=o.userData;if(!u)return;if(u.previewMotion?.type==='pressurePlate')plates.push(o);if(u.linkedCubePuzzleRoot)signals.add(u.linkedCubePuzzleRoot);if(u.linkedPressurePlateRoot)signals.add(u.linkedPressurePlateRoot);});
    for(const plate of plates)signals.add(plate);
    ruin.pressurePlateRoots=plates;ruin.mechanismSignalRoots=[...signals];
  }
  const MECHANISM_REAPPLY_MS=1000; // Safety net: unchanged mechanisms are still re-posed once a second.
  function updateMechanisms(dt){
    updateBlockPushing(dt); // Plate overlap sees the same interpolated pose that collision and rendering use.
    mechanismSignalRoots();
    for(const plate of ruin.pressurePlateRoots){
      ruin.api.syncPressurePlates(plate);
      window.RuinInteractionAudio?.watchPlate?.(plate,Number(plate.userData?.weightProgress)>.5); // Only weight crossing the physical plate's press threshold clicks.
    }
    ruin.api.tickRuntime(dt);
    for(const m of ruin.mechanisms.values()){
      const linkedPlate=m.root.userData?.linkedPressurePlateRoot;
      const linkedSignal=m.root.userData?.linkedCubePuzzleRoot;
      const signalProgress=Number(linkedSignal?.userData?.solveProgress);
      const plateProgress=Number(linkedPlate?.userData?.weightProgress);
      const hasExternalTarget=m.externalTarget!==null&&m.externalTarget!==undefined&&Number.isFinite(Number(m.externalTarget)); // Modular composition may deliberately take ownership of an already-authored V50 mechanism.
      if(hasExternalTarget){
        const desired=clamp(Number(m.externalTarget),0,1);
        m.progress+=clamp(desired-m.progress,-dt*1.55,dt*1.55); // Uses the same smooth progress cadence as ordinary wide stone doors instead of snapping collision while leaving the render signal at zero.
        if(Math.abs(m.progress-desired)<.001)m.progress=desired;
      }else if(m.manualFallback){
        const linkedTarget=Math.max(Number.isFinite(signalProgress)?signalProgress:0,Number.isFinite(plateProgress)?plateProgress:0);
        const desired=Math.max(m.target,linkedTarget); // Either the nearby lift control or its projectile activator can raise it; neither can strand the player.
        m.progress+=clamp(desired-m.progress,-dt*1.55,dt*1.55);
      }else if(Number.isFinite(signalProgress)) m.progress=clamp(signalProgress,0,1); // Projectile glyph runtime publishes a smooth solveProgress here; applying it closes the missing signal→animation bridge.
      else if(Number.isFinite(plateProgress)) m.progress=clamp(plateProgress,0,1);
      else m.progress+=clamp(m.target-m.progress,-dt*1.55,dt*1.55); // Ungated/manual doors use the same authored V50 progress animation.
      if(Math.abs(m.progress-m.target)<.001&&!linkedPlate&&!linkedSignal&&!hasExternalTarget)m.progress=m.target;
      if(hasExternalTarget||m.manualFallback){ // V50's applyMechanismProgress animates from the linked signal/plate whenever one exists and ignores the progress passed in, so an external override (hallway glyph gate, ossuary chord) or a manual lift control must be written into that signal, or the mechanism never visibly moves and its collision stays put.
        if(linkedSignal)linkedSignal.userData.solveProgress=m.progress;
        else if(linkedPlate)linkedPlate.userData.weightProgress=m.progress;
      }
    }
    for(const m of ruin.mechanisms.values()){
      const soundSource=m.type==='stoneDoor'
        ?(m.root.children||[]).find(child=>child.isMesh&&child.geometry)||m.root
        :m.root; // Share the physical door-panel identity with the native V50 controller to avoid two simultaneous recordings.
      window.RuinInteractionAudio?.watchMovement?.(soundSource,m.progress);
    } // Emit one stone rumble per physical motion, never during the once-a-second reapply pass.
    // applyProgress re-traverses each mechanism; it is a pure function of its
    // progress and the plate/glyph signals, so it only runs when those change.
    let signals='';for(const root of ruin.mechanismSignalRoots)signals+=(root.userData.weightProgress??'')+','+(root.userData.solveProgress??'')+';';
    const now=performance.now();
    const due=(owner,progress)=>{const st=owner.userData;if(st.__appliedProgress===progress&&st.__appliedSignals===signals&&now-st.__appliedAt<MECHANISM_REAPPLY_MS)return false;st.__appliedProgress=progress;st.__appliedSignals=signals;st.__appliedAt=now;return true;};
    for(const m of ruin.mechanisms.values())if(due(m.root,m.progress))ruin.api.applyProgress(m.root,m.progress);
    for(const a of ruin.activators){
      const m=ruin.mechanisms.get(a.userData?.linkedMechanismId);
      if(m&&!['pressurePlate','linkedCubePillars'].includes(a.userData?.activatorType)&&due(a,m.progress))ruin.api.applyProgress(a,m.progress);
    }
    if(ruin.occupancy?.refresh())updateBadge();
  }
  DS.addBeforeRenderClient(()=>{if(!ruin)return;if(deps.getCurrentArea?.()!==MAP_ID)return;const now=performance.now(),dt=clamp((now-frameLastMs)/1000,0,.05);frameLastMs=now;updateTransitDoors(dt);updateMechanisms(dt);ruin.shaftObeliskRuntime?.tick?.(dt);reconcilePlayer(now);ruin.shaftLayerRuntime?.tick?.(dt);ruin.nativeV50Runtime?.tick?.(dt);ruin.shaftStyleTick?.();});

  const BADGE_PART_ORDER=['base','storyVault','solo','challenge','hooks','motion','simple','hachutu','lich','coverage','shaft'];
  function setDebugBadgePart(part,text){
    // All ruin diagnostics write a *named segment* instead of caching/appending the entire
    // shared badge text. This makes frame-client order irrelevant and prevents runaway growth.
    if(!ruin||!devModeEnabled()||!BADGE_PART_ORDER.includes(part))return false;
    const badge=document.getElementById('devRandomRuinBadge');
    if(!badge)return false;
    const parts=badge._ruinDebugBadgeParts||(badge._ruinDebugBadgeParts=Object.create(null));
    const value=String(text||'');
    if(parts[part]===value)return true;
    parts[part]=value;
    const composed=BADGE_PART_ORDER.map(key=>parts[key]||'').join('');
    if(badge.textContent!==composed)badge.textContent=composed;
    return true;
  }
  // Opt-in: DevRandomRuin.setDebugBadgeEnabled(true), or load with ?ruinBadge=1.
  function debugBadgeEnabled(){
    try{if(/[?&]ruinBadge=1\b/.test(String(location.search)))return true;return localStorage.getItem('hobunjiRuinDebugBadge')==='1';}catch(_){return false;}
  }
  function setDebugBadgeEnabled(on){
    try{localStorage.setItem('hobunjiRuinDebugBadge',on?'1':'0');}catch(_){}
    const badge=document.getElementById('devRandomRuinBadge');if(badge&&!on)badge.style.display='none';
    updateBadge();
  }
  function updateBadge(){
    if(!ruin||!devModeEnabled())return; // Diagnostics badge is for Dev Mode only; wilderness-site ruins are ordinary play.
    if(!debugBadgeEnabled()){const hidden=document.getElementById('devRandomRuinBadge');if(hidden)hidden.style.display='none';return;} // Dungeon data stays off the gameplay screen unless asked for; the seed lives in the objective window.
    let b=document.getElementById('devRandomRuinBadge'); // Used as the existing mobile-visible Random Test Ruin diagnostic badge.
    if(!b){
      b=document.createElement('div');
      b.id='devRandomRuinBadge';
      b.style.cssText='position:fixed;left:10px;bottom:10px;z-index:65;box-sizing:border-box;max-width:calc(100vw - 20px);max-height:3.8em;overflow:hidden;white-space:normal;overflow-wrap:anywhere;line-height:1.25;padding:6px 9px;border:1px solid rgba(255,255,255,.2);border-radius:7px;background:rgba(12,14,12,.82);color:#ddd;font:11px monospace;pointer-events:auto;cursor:pointer;touch-action:pan-y';
      b.title='Tap or click to expand/collapse the ruin diagnostics';
      b.tabIndex=0;b.setAttribute('role','button');
      b.setAttribute('aria-label','Expand or collapse ruin diagnostics');
      const toggle=()=>{
        const expanded=b.dataset.ruinBadgeExpanded!=='1';
        b.dataset.ruinBadgeExpanded=expanded?'1':'0';
        b.style.maxHeight=expanded?'min(35vh, 250px)':'3.8em';
        b.style.overflowY=expanded?'auto':'hidden';
        b.setAttribute('aria-expanded',String(expanded));
      };
      b.addEventListener('click',toggle);
      b.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();toggle();}});
      document.body.appendChild(b);
    }
    const vault=ruin.storyVault?ruin.storyVaultVisuals:null;
    const footprints=ruin.storyVaultFootprintAssets;
    setDebugBadgePart('storyVault',vault?(' · Vault footprints '+(footprints.left.ready?'L✓':'L?')+'/'+(footprints.right.ready?'R✓':'R?')+
      (ruin.storyVaultDecalError?' ERR '+ruin.storyVaultDecalError.slice(0,130):'')+
      ' · breach '+(vault.breach.fallback?'fallback: '+vault.breach.error.slice(0,100):vault.breach.clusters+' V50 heaps / '+vault.breach.triangles+' tris')):'');
    const occupancy=ruin.occupancy?.snapshot?.(); // Used to retain the existing red/green/blue occupancy counts in the badge.
    const roomPuzzleCounts=Object.values(ruin.puzzleGeneration?.countsByRoom||{}).map(Number); // Used to verify the configured room cap without opening devtools.
    const maxRoomPuzzles=roomPuzzleCounts.length?Math.max(...roomPuzzleCounts):0; // Used to report the busiest generated room.
    const capLabel=ruin.puzzleOptions?.maxPerRoom?String(ruin.puzzleOptions.maxPerRoom):'∞'; // Used to distinguish a finite cap from the default unlimited setting.
    const solvabilityLabel=ruin.solvability?.ok?('solvable ✓'+(ruin.generationAttempt>1?' after '+ruin.generationAttempt+' tries':'')):'solvability ?'; // Mobile-visible proof that this accepted seed passed the pre-entry audit.
    const darkness=getDarknessSettings(); // Shows whether the test-only darkness override is active without requiring desktop devtools.
    const darknessLabel=darkness.enabled?(Math.round(darkness.severity*100)+'% override'):'themed';
    const hachutu=ruin.hachutu?window.DevHachutuRuin?.brief?.():null; // A compact mobile-facing meter; full detailed snapshot remains accessible on the Dev Ruin API.
    setDebugBadgePart('hachutu',hachutu?(' · Hachutu weeds '+hachutu.weeds+'/3, wave '+hachutu.wave+'/3, boss '+hachutu.boss+' · root '+hachutu.tear+(hachutu.issue?' · ERR '+hachutu.issue.slice(0,120):'')):'');
    const layers=ruin.shaftLayerRuntime?.getState?.(); // Visible mobile count reflects instantiated gameplay, never just planning metadata.
    const nativeState=ruin.nativeV50Runtime?.getState?.(); // Reuse one diagnostics snapshot per badge update.
    const layerBadge=layers?(' · shaft '+layers.floors+' floors · physical hall '+ruin.shaftConnection.length+
      ' cells'+(ruin.shaftConnection.straightVestibule?' · direct vestibule ✓':'')+
      ' · V50 motifs '+(ruin.shaftConnection.patternedWallPanels||0)+' panels/'+(ruin.shaftConnection.patternedPilasters||0)+' pillars · '+layers.wings+' wings · gates '+layers.challengesSolved+'/'+layers.challengesTotal+
      ' · braziers '+layers.lit+'/'+layers.braziers+
      ' · rope '+layers.ropeChainsLinked+' ('+layers.floorlessCells+' void tiles)'+
      ' · statue '+layers.defenseRoomsReady+' ready'+
      (nativeState?' · V50 '+nativeState.rooms+' native rooms / '+nativeState.hallways+' halls · reserved '+nativeState.perFloor.filter(f=>f.reservationVerified).length+'/'+nativeState.floors:'')+
      (layers.defenseErrors?.length?' · STATUE ERR '+layers.defenseErrors.map(d=>d.id+': '+d.error).slice(0,2).join('; ').slice(0,210):'')+
      (layers.pendingRuntimeLinks?.length?' · HOOK? '+layers.pendingRuntimeLinks.slice(0,4).map(link=>link.kind+'@'+link.wingId).join(','):''))
      :ruin.shaftConnection?(' · shaft '+ruin.shaftConnection.floorCount+' floors · physical hall '+ruin.shaftConnection.length+' cells')
      :ruin.shaftGrids?.size?' · shaft: elevation-aware walls/climbs':''; // Mobile diagnostic without opening a devtools console.
    const ob=ruin.shaftObeliskRuntime?.getState?.(); // Show the real shaft rhythm on mobile without needing devtools or console access.
    setDebugBadgePart('shaft',layerBadge+(ob?' · '+ob.method+' · '+ob.pit+' abyss · '+(ob.active?'beat '+ob.beat+'/4 · measure '+ob.measure+'/4':'cycle paused')+' · moving '+ob.moving+(ruin.obeliskFall?' · FALL '+ruin.obeliskFall.y.toFixed(1):''):''));
    setDebugBadgePart('solo',ruin.singleRoomTrial?(' · LAB '+ruin.singleRoomTrial.kind+' · '+ruin.singleRoomTrial.mode+' · NO LOOT'):''); // Mobile-visible proof of the current isolated challenge.
    setDebugBadgePart('base',MAP_ID+' · seed '+ruin.seed+' · '+(ruin.meta.rooms?.length||0)+' rooms · '+solvabilityLabel+' · puzzles '+maxRoomPuzzles+'/'+capLabel+' max-room · tiles R'+(occupancy?.blocked.length||0)+' G'+(occupancy?.causes.length||0)+' B'+(occupancy?.effects.length||0)+' · cliff '+(ruin.denMaterialMeshCount||0)+' · oldstone '+(ruin.legacyStoneMaterialCount||0)+' · unlit +'+(ruin.unlitConvertedMaterialCount||0)+'/lit '+(ruin.remainingLitMaterialCount||0)+' · combat '+(ruin.wallStyle==='cavern'?'✓':'?')+' · '+ruin.theme+' · dark '+darknessLabel+' · rev '+(occupancy?.revision||0));
    b.style.display='';
  }
  let puzzleLabMenu; // Holds the in-arena HUD controls for entry, reroll and exit.
  function closePuzzleLabMenu(){
    if(!puzzleLabMenu)return;
    puzzleLabMenu.lock?.release?.();
    puzzleLabMenu.lock=null;
    puzzleLabMenu.panel.hidden=true;
    puzzleLabMenu.button.setAttribute('aria-expanded','false');
  }
  function setPuzzleLabStatus(phase,error){
    const feedback=puzzleLabMenu?.feedback; // Announces runtime state changes to the visible panel and assistive tech.
    if(!feedback||!ruin?.singleRoomTrial)return;
    const message=phase==='error'?'Fixture failed: '+error
      :phase==='solved'?'Complete'
      :phase==='loading'?'Preparing the fixture…':'Ready to test';
    if(feedback.dataset.phase!==phase)feedback.dataset.phase=phase;
    if(feedback.textContent!==message)feedback.textContent=message;
  }
  function refreshPuzzleLabMenu(){
    if(!puzzleLabMenu)return;
    const {button,choice,status,labels,updateHint}=puzzleLabMenu;
    const trial=ruin?.singleRoomTrial; // Only a developer's active one-room lab may expose the tab.
    const visible=!!trial&&devModeEnabled()&&deps?.getCurrentArea?.()===MAP_ID;
    button.hidden=!visible;
    if(!visible){closePuzzleLabMenu();return;}
    choice.value=trial.kind;
    status.textContent=(labels.get(trial.kind)||trial.kind)+' · Seed '+ruin.seed+' · No loot';
    updateHint();
    setPuzzleLabStatus('loading');
  }
  function bindPuzzleLabMenu(){
    if(puzzleLabMenu)return;
    const button=document.getElementById('devRuinLabBtn');
    const panel=document.getElementById('devRuinLabPanel');
    const catalog=window.DevRuinSingleRoomTrial; // Both the panel and validation read the same catalog.
    if(!button||!panel||!catalog)return;
    const choice=document.getElementById('devRuinLabChoice');
    const load=document.getElementById('devRuinLabLoad');
    const reset=document.getElementById('devRuinLabReset');
    const status=document.getElementById('devRuinLabStatus');
    const feedback=document.getElementById('devRuinLabFeedback');
    const hint=document.getElementById('devRuinLabHint');
    const entries=[...catalog.TYPES,...catalog.MECHANISMS]; // The catalog owns names and instructions for both puzzle groups.
    const labels=new Map(entries);
    const hints=new Map(entries.map(([key,,instruction])=>[key,instruction]));
    const updateHint=()=>{hint.textContent=hints.get(choice.value)||'Roll a complete puzzle using the normal ruin odds.';};
    choice.add(new Option('Random puzzle (ruin odds)','weighted'));
    for(const [label,entries] of [['Complete puzzles',catalog.TYPES],['Individual mechanisms',catalog.MECHANISMS]]){
      const group=document.createElement('optgroup'); // Separates the normal puzzle roll from direct component testing.
      group.label=label;
      for(const [key,name] of entries)group.append(new Option(name,key));
      choice.append(group);
    }
    puzzleLabMenu={button,panel,choice,status,feedback,labels,updateHint,lock:null};
    choice.addEventListener('change',updateHint);
    button.addEventListener('click',()=>{
      if(button.hidden)return;
      if(!panel.hidden){closePuzzleLabMenu();return;}
      panel.hidden=false;
      window.ShoulderCamPointerLock?.release?.();
      button.setAttribute('aria-expanded','true');
      puzzleLabMenu.lock=window.CharacterActionLocks?.acquire?.({
        owner:'dev-ruin-puzzle-lab',reason:'Choosing a test fixture',
        participants:[{id:'player',channels:['movement','tools','actions']}],
      });
      choice.focus();
    });
    const close=()=>{closePuzzleLabMenu();if(!button.hidden)button.focus();}; // Returns keyboard focus to the tab.
    document.getElementById('devRuinLabClose')?.addEventListener('click',close);
    panel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();close();}});
    const launch=async replay=>{
      if(button.hidden||load.disabled||!ruin?.singleRoomTrial||deps.getCurrentArea?.()!==MAP_ID)return;
      const {seed,theme,singleRoomTrial}=ruin; // Preserve the actual generated seed and tradition for a reset.
      const puzzleType=replay?singleRoomTrial.kind:choice.value;
      load.disabled=reset.disabled=true;
      deps.showToast?.(replay?'Resetting this fixture…':'Loading '+(labels.get(puzzleType)||'a random puzzle')+'…',true);
      try{await generate(replay?seed:randomSeed(),{singleRoomTrial:true,puzzleType,theme});}
      finally{load.disabled=reset.disabled=false;}
    };
    load.addEventListener('click',()=>launch(false));
    reset.addEventListener('click',()=>launch(true));
  }
  function installSettingsButton(){
    bindPuzzleLabMenu();
    if(!devModeEnabled())return;
    const arena=document.getElementById('devTeleportArenaBtn'); // Used as the stable Settings anchor for the Random Test Ruin controls.
    if(!arena||document.getElementById('devRandomTestRuinBtn'))return;
    const row=document.createElement('div'); // Used for the existing Generate action.
    row.className='settings-row';
    row.setAttribute('data-dev-only','');
    row.innerHTML='<div class="settings-label"><div class="settings-name">Random Test Ruin</div><div class="settings-desc">Generate a session-only playable V50 ruin. Rooted Stone Age mode uses the new rockified architecture, tiled boulder floor, Temple vegetation and growing puzzle mechanisms.</div></div><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="devRandomRuinRootMechanisms">Rooted Stone Age ruin</label><button type="button" id="devRandomTestRuinBtn" class="settings-small-btn">Generate</button>';
    arena.closest('.settings-row')?.insertAdjacentElement('afterend',row);
    const hachutuButton=document.createElement('button');hachutuButton.type='button';hachutuButton.className='settings-small-btn';hachutuButton.textContent='Hachutu Temple';hachutuButton.title='Developer-only Maskbound / live-root challenge test ruin';
    hachutuButton.addEventListener('click',()=>generate(randomSeed(),{hachutu:true,stoneAge:true,rootMechanisms:true}));
    row.appendChild(hachutuButton);
    const shaftButton=document.createElement('button'); // Mobile-accessible shaft test entry.
    shaftButton.type='button';shaftButton.className='settings-small-btn';shaftButton.textContent='Shaft Hub';
    shaftButton.addEventListener('click',generateShaftTest);row.appendChild(shaftButton);
    const composedButton=document.createElement('button'); // Mobile-accessible ruin with a forced walk-in plinth trial.
    composedButton.type='button';composedButton.className='settings-small-btn';composedButton.textContent='V50 + Plinth Trial Room';
    composedButton.addEventListener('click',()=>generate(randomSeed(),{composedTrial:true,theme:'hronal'}));row.appendChild(composedButton);
    const soloSelector=document.createElement('select'); // Chooses the exact puzzle or a sampled normal-plan challenge for the one-room dev lab.
    soloSelector.id='devRandomRuinSinglePuzzleType';soloSelector.setAttribute('aria-label','Single-room puzzle type');
    soloSelector.innerHTML='<option value="weighted">Random (layered-wing odds, no plate)</option>'+((window.DevRuinSingleRoomTrial?.TYPES||[]).map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join(''));
    try{const saved=localStorage.getItem(SINGLE_ROOM_PUZZLE_KEY);if([...soloSelector.options].some(opt=>opt.value===saved))soloSelector.value=saved;}catch(_){}
    soloSelector.addEventListener('change',()=>{try{localStorage.setItem(SINGLE_ROOM_PUZZLE_KEY,soloSelector.value);}catch(_){}});
    const soloLabel=document.createElement('label'); // Keeps the selector touch-friendly in the existing Settings row on mobile.
    soloLabel.style.cssText='display:flex;align-items:center;gap:6px;flex-wrap:wrap';soloLabel.textContent='One-room puzzle';soloLabel.appendChild(soloSelector);row.appendChild(soloLabel);
    const soloButton=document.createElement('button'); // Generates only the selected V50 room; no shaft, extra rooms or loot grants.
    soloButton.type='button';soloButton.id='devRandomRuinSingleRoomBtn';soloButton.className='settings-small-btn';soloButton.textContent='Generate 1 Room (No Loot)';
    soloButton.addEventListener('click',()=>generate(randomSeed(),{singleRoomTrial:true,puzzleType:soloSelector.value}));row.appendChild(soloButton);
    row.querySelector('#devRandomTestRuinBtn')?.addEventListener('click',()=>{
      const selected=document.getElementById('devRandomRuinRootMechanisms')?.checked===true; // Single switch enables both the complete Stone Age environment and rooted mechanisms.
      generate(randomSeed(),{rootMechanisms:selected,stoneAge:selected});
    });

    const optionsRow=document.createElement('div'); // Used to host the collapsed per-generator puzzle controls directly beneath Generate.
    optionsRow.className='settings-row';
    optionsRow.setAttribute('data-dev-only','');
    optionsRow.style.display='block';
    const optionMarkup=PUZZLE_OPTION_ROWS.map(([key,label])=>`<label style="display:flex;align-items:center;gap:7px;min-height:28px"><input type="checkbox" data-ruin-puzzle-option="${key}"><span>${label}</span></label>`).join(''); // Used to keep the checkbox list data-driven and mobile-wrappable.
    optionsRow.innerHTML=`<details id="devRandomRuinPuzzleOptions" style="width:100%"><summary class="settings-name" style="cursor:pointer;user-select:none">Puzzle Generation</summary><div class="settings-desc" style="margin-top:4px">Simple-mode puzzle families. Projectile targets use V50's proven hit runtime; the other three are independent hazards/traversal and never lock the room graph.</div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:4px 12px;margin-top:8px">${optionMarkup}</div><label style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:8px"><span>Max projectile puzzles per room <small style="opacity:.72">(0 = unlimited)</small></span><input id="devRandomRuinMaxPuzzlesPerRoom" type="number" min="0" max="12" step="1" inputmode="numeric" style="width:74px"></label></details>`;
    row.insertAdjacentElement('afterend',optionsRow);
    bindPuzzleOptionsPanel(optionsRow.querySelector('#devRandomRuinPuzzleOptions'));

    const darknessRow=document.createElement('div'); // Test-only lighting control kept separate from puzzle-generation options.
    darknessRow.className='settings-row';
    darknessRow.setAttribute('data-dev-only','');
    darknessRow.innerHTML='<div class="settings-label"><div class="settings-name">Test Ruin Darkness</div><div class="settings-desc">Lich-themed darkness is always active. Enable the severity override for easier puzzle inspection.</div></div><div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px 12px"><label style="display:flex;align-items:center;gap:6px"><input id="devRandomRuinDarknessEnabled" type="checkbox"><span>Darkness</span></label><label style="display:flex;align-items:center;gap:6px"><span>Severity</span><input id="devRandomRuinDarknessSeverity" type="range" min="0" max="100" step="1" value="100" style="width:min(180px,32vw)"><output id="devRandomRuinDarknessSeverityValue">100%</output></label></div>';
    optionsRow.insertAdjacentElement('afterend',darknessRow);
    bindDarknessControls(darknessRow);
    const mistRow=document.createElement('div'); // Dev-only, mobile-friendly live mist tuning and JSON export.
    mistRow.className='settings-row';mistRow.setAttribute('data-dev-only','');mistRow.style.display='block';
    const mistFields=[['opacity0','Inner opacity',100],['opacity1','Middle opacity',100],['opacity2','Outer opacity',100],['h','Hue',360],['s','Saturation',100],['v','Value',100]];
    const mistMarkup=mistFields.map(([key,label,max])=>`<label style="display:grid;grid-template-columns:minmax(86px,1fr) minmax(80px,2fr) 45px;gap:8px;align-items:center;min-height:32px"><span>${label}</span><input aria-label="${label}" data-mist-field="${key}" type="range" min="0" max="${max}" step="1" style="width:100%"><output></output></label>`).join('');
    mistRow.innerHTML=`<details id="devDungeonMistControls"><summary class="settings-name">Dungeon Mist — Opacity &amp; HSV</summary><div class="settings-desc">Live preview per tradition. Ordinary ruins cap effective ring opacity at 45%. Ordinary ruin rings are independent of the outdoor fog sliders. Changes last for this session; export JSON to keep them.</div><label>Tradition <select data-mist-theme><option value="hronal">Hronal</option><option value="tothal">Tothal</option><option value="kanthic">Kanthic</option><option value="other">Other</option></select></label>${mistMarkup}<div style="display:flex;flex-wrap:wrap;gap:8px"><button type="button" class="settings-small-btn" data-mist-reset>Reset tradition</button><button type="button" class="settings-small-btn" data-mist-export>Export JSON</button></div></details>`;
    darknessRow.insertAdjacentElement('afterend',mistRow);
    bindDungeonMistControls(mistRow.querySelector('#devDungeonMistControls'));
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',installSettingsButton,{once:true});else installSettingsButton();

  // True while the player is inside the shaft room's shell (gallery or central chamber, any story).
  function isPlayerInShaft(){
    const plan=ruin?.shaftHubPlan;
    if(!plan||!deps?.player||deps.getCurrentArea?.()!==MAP_ID)return false;
    const half=plan.options.shaftSize/2+1.5,x=deps.player.x/deps.TILE-plan.shaft.anchor.x,z=deps.player.y/deps.TILE-plan.shaft.anchor.z;
    return Math.abs(x)<=half&&Math.abs(z)<=half;
  }
  window.DevRandomRuin=Object.freeze({isPlayerInShaft,getLichName:()=>ruin?.lichName||null,setDebugBadgeEnabled,getSeed:()=>ruin?.seed??null,getTitle:()=>ruin?arrivalTitle(ruin):'',getVestibuleRoots:()=>ruin?{stone:ruin.vestibuleStone||null,props:ruin.stoneAgeStats?.props||0,bindings:ruin.rootGrowthBindings?.length||0,rooted:!!ruin.rootedMechanisms,ms:ruin.vestibuleRootMs||0,error:ruin.vestibuleRootError||null}:null,generate,generateStoryVault,reroll:()=>ruin?.shaftTest?generateShaftTest():generate(randomSeed(),ruin?.singleRoomTrial?{singleRoomTrial:true,puzzleType:ruin.singleRoomTrial.mode==='weighted'?'weighted':ruin.singleRoomTrial.kind}:{hachutu:ruin?.hachutu===true,rootMechanisms:ruin?.rootedMechanisms===true,stoneAge:ruin?.stoneAgeRequested===true,composedTrial:ruin?.composedTrialForced===true?true:undefined}),clear:()=>{if(deps?.getCurrentArea?.()===MAP_ID)leaveRuin();else clearRuntime(true);},leave:leaveRuin,exitTo,getInteractionControls:()=>ruin?ruin.controls.filter(control=>control.kind!=='story-vault-pedestal'||window.DelversGuild?.vaultPhase?.()==='search').map(control=>({...control,range:Number.isFinite(Number(control.range))?Number(control.range):CONTROL_RANGE})):[],registerLabPushBlock,unregisterLabPushBlock,resetBroodPushBlocks,getNativeV50TestRuntime:()=>devModeEnabled()?ruin?.nativeV50Runtime||null:null, // Developer-mode-only diagnostic handle for Playwright to exercise the actual generated puzzle controls and stage gates; not a gameplay solver.
    setPuzzleLabStatus,excludeFloorShellArea,
    getRuntimeContext:()=>ruin?{scene:ruin.scene,grid:ruin.grid,root:ruin.localeRoot,meta:ruin.meta,floorSet:ruin.floorSet,floorScope:SCOPE,floorOrigin:{x:entryPadX,z:entryPadZ},tileScale:RUIN_TILE_SCALE,ceilingY:ruin.ceilingY,spawn:{...ruin.spawn},cols:ruin.cols,rows:ruin.rows,sanctumMapSize:ruin.sanctumMapSize,sanctumPlan:ruin.sanctumPlan||null,lichColor:ruin.lichColor||null, // Shared actual ruin magic color for the hood emission bake.
    shaftEntrance:ruin.compactVestibule?window.RuinShaftConnector?.entranceOutside?.(ruin.meta,{x:entryPadX,z:entryPadZ},RUIN_TILE_SCALE)||null:null,seed:ruin.seed,theme:ruin.theme,tier:ruin.tier||null,specialBoss:ruin.specialBoss,ruinName:ruin.ruinName,hachutu:!!ruin.hachutu,stoneAge:!!ruin.stoneAge,stoneAgeStats:ruin.stoneAgeStats||null,shaftHub:!!ruin.shaftHub,singleRoomTrial:ruin.singleRoomTrial||null,labFurniture:ruin.labFurniture,noLoot:ruin.noLoot===true,puzzleOptions:{...ruin.puzzleOptions}}:null,getPuzzleGenerationOptions:()=>readPuzzleGenerationOptions(),setPuzzleGenerationOptions:options=>savePuzzleGenerationOptions(options),getOccupancySnapshot:()=>ruin?.occupancy?.snapshot?.()||null,hasOccupancy:()=>!!ruin?.occupancy?.snapshot,debugPlayerCollision:()=>{ // Pixel Probe readout: the 3D voxel grid (not the footprint registry) is what snaps to whole tiles.
      if(!ruin||!deps?.player)return null;
      const x=deps.player.x/deps.TILE,z=deps.player.y/deps.TILE,grid=shaftAt(x,z,ruin.supportY);
      const out={x:+x.toFixed(3),z:+z.toFixed(3),supportY:ruin.supportY,supportId:ruin.supportId,lastAccepted:ruin.lastAcceptedPx?{x:+(ruin.lastAcceptedPx.x/deps.TILE).toFixed(3),z:+(ruin.lastAcceptedPx.y/deps.TILE).toFixed(3)}:null,shaftGrids:ruin.shaftGrids?.size||0,grid:null};
      if(grid){
        const level=grid.yToLevel(ruin.supportY+1e-5),col=grid.xToCol(x),row=grid.zToRow(z),cells=[];
        for(let r=row-1;r<=row+1;r++)for(let c=col-1;c<=col+1;c++)cells.push(grid.inBounds(c,r,0)?(grid.hasHeadroom(c,r,level)?'.':'#'):'-');
        out.grid={level,col,row,blockedHere:shaftBlocks(grid,x,z,level),cells3x3:cells.join('')};
      }
      return out;
    },getLastSolvabilityAudit:()=>lastGenerationAudit?JSON.parse(JSON.stringify(lastGenerationAudit)):null,getShaftSanctumDoorSite:()=>ruin?.shaftSanctumDoorSite||null, // The verified inner shaft-wall threshold is the only normal Great Door entrance.
    getCheckpointState:()=>ruin?.checkpointRuntime?.getState?.()||null, // Mobile diagnostics: active checkpoint, shaft ignition and each white brazier.
    getShaftNetworkState:()=>ruin?{...ruin.shaftLayerRuntime?.getState?.(),obelisk:ruin.shaftObeliskRuntime?.getState?.()||null,
      airborne:ruin.obeliskFall?{height:ruin.obeliskFall.y,verticalSpeed:ruin.obeliskFall.v}:null}:null,
    getShaftCollisionMap:(requestedFloor=0)=>{
      if(!ruin?.shaftGrids?.size)return null;
      const count=ruin.shaftHubPlan?.floorCount||1;
      const floor=Math.max(0,Math.min(count-1,Math.floor(Number(requestedFloor)||0)));
      const y=floor*(ruin.shaftHubPlan?.options?.floorHeight||4);
      const blocked=new Set(),open=new Set(); // A floor-specific projection of the ACTUAL CellGrid3D solids; the old occupancy legend cannot see these voxels.
      const gridOwners=new Map(); // Per-cell authoritative voxel grid; collisions and map projections must agree at overlapping shaft/wing mouths.
      for(const [scope,entry] of ruin.shaftGrids){
        const grid=entry.grid,level=grid.yToLevel(y+.05);
        if(level<0||level>=grid.levels)continue;
        for(let row=0;row<grid.rows;row++)for(let col=0;col<grid.cols;col++){
          if(!grid.inBounds(col,row,level))continue;
          const x=grid.colToX(col+.5),z=grid.rowToZ(row+.5);
          const cx=Math.floor(x),cz=Math.floor(z);
          if(cx<0||cz<0||cx>=ruin.cols||cz>=ruin.rows||entry.contains&&!entry.contains(x,z))continue;
          const key=cx+','+cz;
          let owner=gridOwners.get(key);
          if(owner===undefined){owner=window.RuinLayerPlayable?.selectGrid?.(ruin.shaftGrids,cx+.5,cz+.5,y)||null;gridOwners.set(key,owner);}
          if(owner&&owner!==grid)continue; // An unopened border in an overlapping wing cannot hide an open, selectable shaft portal.
          if(grid.isSolid(col,row,level))blocked.add(key);
          else if(grid.canStand(col,row,level))open.add(key);
        }
      }
      for(const key of blocked)open.delete(key);
      return {floor,floorCount:count,floorHeight:ruin.shaftHubPlan?.options?.floorHeight||4,y,
        entryFloor:floor===0?[...(ruin.entryFloorSet||[])]:[], // Original V50 entrance tiles only; the 2D floorSet later includes *all* upper stories.
        blocked:[...blocked],open:[...open]};
    },
    isShaftNetworkComplete:()=>ruin?.shaftLayerRuntime?ruin.shaftNetworkComplete===true:true, // No allocation in the hot Sanctum Great Door update path.
    isSlidingPushBlock:block=>ruin?.blockSlide?.block===block, // Keeps the separate floor-settling pass from adjusting a block mid-slide.
    getGenerationProgress:()=>({phase:generationPhase,elapsedS:+((performance.now()-generationStartedMs)/1000).toFixed(1),attempts:lastGenerationAudit?.attempts?.length||0}),getDarknessSettings,setDebugBadgePart,getOcclusionMeshes:()=>ruin?.occlusionMeshes||null,setPlayerWorldPoint,getPlayerSupportY,getPlayerGroundSupportY,shaftSegmentHit,shaftCreatureCanEnter,syncShaftCreatureFloor,registerShaftGrid,unregisterShaftGrid:scope=>ruin?.shaftGrids?.delete(scope),setLevelRelativeSupport:on=>{if(ruin)ruin.levelRelativeSupport=on!==false;return !!ruin?.levelRelativeSupport;},getGroundSupportYAt,acceptFreeJumpLanding,setMechanismTarget,lockMechanism,unlockMechanism,mechanismInfo,syncPlayerPresentationHeight:syncRuinPresentationHeight,setPresentationSink,shaftBodyBlocksAt,shaftBodyBlocksAtFeet,flightClear,flightLandingY,getState:()=>ruin?{mapId:MAP_ID,storyVault:ruin.storyVault ? {footprints:ruin.storyVaultFootprintCount,doorBlocks:false,puzzles:0,decalReady:ruin.storyVaultDecalReady,decalError:ruin.storyVaultDecalError||null,footprintAssets:ruin.storyVaultFootprintAssets,visuals:ruin.storyVaultVisuals} : null,seed:ruin.seed,theme:ruin.theme,tier:ruin.tier||null,specialBoss:ruin.specialBoss,ruinName:ruin.ruinName,hachutu:!!ruin.hachutu,shaftHub:!!ruin.shaftHub,singleRoomTrial:ruin.singleRoomTrial||null,noLoot:ruin.noLoot===true,shaftConnection:ruin.shaftConnection||null, // The mobile debug snapshot reports the laboratory's chosen puzzle and reward policy.
    shaftLayerRuntime:ruin.shaftLayerRuntime?.getState?.()||null,
    nativeV50Runtime:ruin.nativeV50Runtime?.getState?.()||null,
    stoneBenches:window.RuinStoneBenches?.snapshot?.()||null, // Expose count, coordinates and rejected candidates to the existing mobile diagnostics.
    checkpointTravel:ruin.checkpointRuntime?.getState?.()||null,
    floorShellRepair:ruin.floorShellRepair?.count||0, // Visible supported cells after intentionally floorless puzzle areas have been cut out.
    floorShellCutouts:ruin.floorShellCutouts?.length||0, // Mobile diagnostics show how many rope-pit masks were applied.
    runtimeWallPlanes:ruin.entranceWallPlanes||null,
    runtimeHallways:ruin.entranceHallways||null, // Persist the authoritative floor-zero generated audit after V50's iframe has detached every upper-floor preview root.
    preplannedShaft:{nativeFloors:ruin.preplannedShaft?.nativeFloorCount||0,
      anchor:ruin.preplannedShaft?.shaft?.anchor||null},
    shaftSanctumDoorSite:ruin.shaftSanctumDoorSite?{side:ruin.shaftSanctumDoorSite.side,x:ruin.shaftSanctumDoorSite.x,z:ruin.shaftSanctumDoorSite.z,y:ruin.shaftSanctumDoorSite.floorY}:null, // Mobile debug exposes the actual Great Door wall anchor.
    shaftLayerPlan:ruin.shaftHubPlan?{schema:ruin.shaftHubPlan.schema,floorCount:ruin.shaftHubPlan.floorCount,anchor:ruin.shaftHubPlan.shaft.anchor,spacing:ruin.shaftHubPlan.options.spacing,wings:ruin.shaftHubPlan.floors.map(f=>({floor:f.floor,sides:f.wings.map(w=>w.side),braziers:f.braziers.length}))}:null,requestedSeed:ruin.requestedSeed,sourceSeed:ruin.sourceSeed,tileScale:RUIN_TILE_SCALE,wallStyle:ruin.wallStyle||null,stoneAge:!!ruin.stoneAge,stoneAgeRequested:!!ruin.stoneAgeRequested,stoneAgeStats:ruin.stoneAgeStats||null,rootedMechanisms:!!ruin.rootedMechanisms,rootedMechanismCount:ruin.rootGrowthBindings?.length||0,darkness:getDarknessSettings(),materialStats:{stoneMeshes:ruin.denMaterialMeshCount||0,cliffMeshes:ruin.denMaterialMeshCount||0,converted:ruin.unlitConvertedMaterialCount||0,remainingLit:ruin.remainingLitMaterialCount||0,legacyStone:ruin.legacyStoneMaterialCount||0,totalMeshes:ruin.totalRuinMeshCount||0,ceilingCells:ruin.ceilingCellCount||0,ceilingY:ruin.ceilingY??null,ceilingTextured:!!(Array.isArray(ruin.ceilingMesh?.material)?ruin.ceilingMesh.material:ruin.ceilingMesh?.material)?.map,ceilingMaterialTexture:ruin.ceilingMesh?.material?.map?.userData?.furnitureTexture||null,ceilingNaturalSurface:(Array.isArray(ruin.ceilingMesh?.material)?ruin.ceilingMesh.material[0]:ruin.ceilingMesh?.material)?.userData?.naturalSurface||null,occlusionMeshes:ruin.occlusionMeshes?.length||0},rooms:ruin.meta.rooms?.length||0,plinthTrialRoomId:ruin.shaftHubPlan?.trialRoomId||null,controls:ruin.controls.length,shaftNavigation:[...(ruin.shaftGrids?.entries()||[])].map(([scope,entry])=>({scope,cols:entry.grid.cols,rows:entry.grid.rows,levels:entry.grid.levels,playerLevel:entry.grid.yToLevel(ruin.supportY)})),keyStatueDispensers:(window.KeyStatues?.debugSnapshot?.().dispensers||[]).filter(state=>state.mapId===MAP_ID),authoredPuzzleNodes:window.FurniturePuzzleRuntime?.debug?.().find(record=>record.mapId===MAP_ID)?.nodes||[],mechanisms:[...ruin.mechanisms.values()].map(m=>({id:m.id,type:m.type,progress:m.progress,target:m.target,externalTarget:m.externalTarget??null})),transitDoors:(ruin.transitDoorStates||[]).map(state=>({id:state.door?.id||null,open:+state.open.toFixed(3),target:state.target,axis:state.crossingAxis,center:state.center?{x:+state.center.x.toFixed(3),z:+state.center.z.toFixed(3)}:null})),puzzleOptions:ruin.puzzleOptions,puzzleGeneration:ruin.puzzleGeneration,solvability:ruin.solvability,generationAttempt:ruin.generationAttempt,presentation:presentationSnapshot(),occupancy:ruin.occupancy?.snapshot?.(),dynamic:DS.debugSnapshot()}:null});
})();
