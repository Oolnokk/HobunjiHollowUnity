// Wilderness fishing frenzies + Gullet Fish treasure encounters.
// Loaded before fishing-minigame.js; uses the public Fishing and WildTreasure
// APIs instead of duplicating either subsystem's core state.
(() => {
  'use strict';

  const FRENZY_CONFIG = Object.freeze({ // Used to tune the wilderness frenzy cadence/effects in one place.
    initialDelayHours: [0.25, 1.25],
    respawnDelayHours: [2.0, 5.0],
    retryDelayHours: 0.25,
    lifetimeHours: [1.0, 3.0],
    tileCount: [1, 3],
    scanRadiusTiles: 11,
    biteTimeMultiplier: 0.45,
    rarityMultiplier: Object.freeze({ common: 0.55, uncommon: 1.8, rare: 3.25 }),
    qualityBonusChance: 0.30,
  });
  const GULLET_BASE_ESCAPE_SECONDS = 10; // Keeps the dive ceiling tied to the escape time before the new drift slowdown.
  const GULLET_CONFIG = Object.freeze({ // Used by the secondary-ring Gullet state machine.
    spawnChance: 0.18,
    ringRadius: 128,
    recoveryDurationSec: [1.5, 2.5],
    recoverySpeedDegPerSec: [18, 28],
    sprintDurationSec: [3.5, 5.5],
    sprintSpeedDegPerSec: [160, 230],
    sprintFlipIntervalSec: [0.28, 0.95],
    dashCooldownSec: [3, 7],
    dashDurationSec: [0.28, 0.42],
    hitRadius: 20,
    baseEscapeSeconds: GULLET_BASE_ESCAPE_SECONDS,
    escapeSeconds: GULLET_BASE_ESCAPE_SECONDS / 0.5, // Half base surface drift speed doubles the retrieval window.
    silhouetteBaseWidth: 64,
    silhouetteBaseHeight: 40,
    silhouetteWidthMultiplier: 2,
  });
  const AREA_TO_FISH_ZONE = Object.freeze({ // Used to keep frenzies restricted to wilderness zones that actually have authored fish.
    map_northern_cliffs: 'northernCliffs',
    map_southern_cloud_forest: 'cloudForest',
    map_western_slope: 'westernSlope',
    map_eastern_mire: 'easternMire',
  });
  const PERMANENT_WATER_TYPES = new Set(['river', 'stream', 'waterfall']); // Used to identify wilderness body-of-water edge tiles.

  let fishingDeps = null; // Used by frenzy scanning and Fishing dependency decorators after game.js injects the dependency bag.
  let currentCastFrenzy = false; // Used by the rarity/quality decorators for the cast currently in progress.
  let lastGulletDiscovery = 'No retrieval this session'; // Used by the mobile debug panel to report the most recent special weapon roll.
  let forceNextGullet = false; // Used by the mobile-safe debug panel to guarantee the next Gullet encounter.
  let previousFishingState = null; // Used to detect minigame teardown and clean Gullet presentation reliably.

  const frenzyAreas = new Map(); // Logical deadlines and coordinates only, never scene objects.
  let unsubscribeFrenzyClock = null; // The fishing owner listens to clock restores, with one subscription across reinit.
  let frenzyClockIdentity = null, frenzyClockHour = null; // Reset on world/cycle change or clock restoration.
  const frenzyState = { // Active area's rendered frenzy, separate from its logical record.
    event: null,
    lastArea: null,
    spawnDelayHours: randomRange(FRENZY_CONFIG.initialDelayHours),
    realScanCooldown: 0,
  };
  const gulletState = { // Used to track the optional secondary fish independently of the main fish.
    pendingForCast: false,
    tier: null, // The encounter's frozen treasure rarity; independent of later Town Value changes.
    ownerCast: null, // Reject stale retrievals after cancellation or replacement of the fishing state.
    mode: 'none',
    angleDeg: 0,
    orbitSpeedDegPerSec: 0,
    orbitDirection: 1,
    locomotionPhase: 'sprint',
    locomotionPhaseRemaining: 0,
    sprintFlipRemaining: 0,
    dashCooldownSec: 0,
    dashT: 0,
    dashDurationSec: 0,
    dashStart: null,
    dashEnd: null,
    x: 160,
    y: 160,
    ringGroup: null,
    ringFish: null,
    surfaceSprite: null,
    surfaceStart: null,
    surfaceEnd: null,
    surfaceElapsed: 0,
    treasureGranted: false,
  };

  let featureLoopLastMs = performance.now(); // Used to derive real-time dt for Gullet animation and low-frequency frenzy scans.
  let debugPanel = null; // Used for the optional on-screen mobile debugging controls/status.

  function randomRange(range) {
    const min = Number(range?.[0]) || 0; // Used as the inclusive lower bound for a tunable random range.
    const max = Number(range?.[1]) || min; // Used as the inclusive upper bound for a tunable random range.
    return min + Math.random() * Math.max(0, max - min);
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function fishingZoneForArea(area) {
    const zone = AREA_TO_FISH_ZONE[area] || null; // Used to map a wilderness map id onto Fishing's authored zone key.
    if (!zone) return null;
    const defs = window.FishCatalog?.buildFishingDefs?.(); // Used to avoid spawning frenzies in wilderness maps with no authored fish yet.
    return defs?.[zone]?.length ? zone : null;
  }

  function tileKey(area, col, row) {
    return `${area}:${col},${row}`;
  }

  function activeTileAt(col, row) {
    try {
      return fishingDeps?.getActiveTileAt?.(col, row) || null;
    } catch (_) {
      return null;
    }
  }

  function isPermanentWaterTile(tile) {
    const type = String(tile?.type ?? '').toLowerCase(); // Used to normalize TileType string values before water-edge tests.
    return PERMANENT_WATER_TYPES.has(type);
  }

  function isWaterEdgeTile(col, row) {
    const tile = activeTileAt(col, row); // Used as the candidate permanent-water tile.
    if (!isPermanentWaterTile(tile)) return false;
    const cardinal = [[1, 0], [-1, 0], [0, 1], [0, -1]]; // Used to identify whether the water tile touches shoreline on any cardinal side.
    return cardinal.some(([dc, dr]) => !isPermanentWaterTile(activeTileAt(col + dc, row + dr)));
  }

  function collectNearbyWaterEdges() {
    const area = fishingDeps?.getCurrentArea?.(); // Used to gate frenzy scans to fish-bearing wilderness zones.
    if (!fishingZoneForArea(area)) return [];
    const playerMesh = fishingDeps?.playerMesh; // Used to center the frenzy candidate scan around the player.
    if (!playerMesh?.position) return [];
    const centerCol = Math.floor(playerMesh.position.x); // Used as the tile-space X origin for the nearby scan.
    const centerRow = Math.floor(playerMesh.position.z); // Used as the tile-space Z origin for the nearby scan.
    const radius = FRENZY_CONFIG.scanRadiusTiles; // Used as the maximum tile distance considered "near you".
    const candidates = []; // Used to collect valid shoreline water tiles for randomized frenzy placement.
    for (let row = centerRow - radius; row <= centerRow + radius; row++) {
      for (let col = centerCol - radius; col <= centerCol + radius; col++) {
        const dist = Math.hypot(col - centerCol, row - centerRow); // Used to reject tiles outside the circular scan radius.
        if (dist > radius || !isWaterEdgeTile(col, row)) continue;
        candidates.push({ col, row, dist });
      }
    }
    return candidates;
  }

  function disposeFrenzyMarker(marker) {
    const group = marker?.group; // Used to detach and dispose one frenzy marker group.
    if (!group) return;
    group.parent?.remove(group);
    group.traverse?.(obj => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) obj.material.forEach(mat => mat?.dispose?.());
      else obj.material?.dispose?.();
    });
  }

  function clearFrenzyEvent(preserveLogical = false) {
    const event = frenzyState.event; // Used to remove every visual belonging to the active frenzy.
    if (event?.tiles) event.tiles.forEach(disposeFrenzyMarker);
    if (!preserveLogical && event) {
      const record = frenzyAreas.get(event.area);
      if (record) record.event = null;
    }
    frenzyState.event = null;
  }

  function buildFrenzyMarker(area, col, row) {
    const THREE_NS = window.THREE; // Used to build the small water-surface disturbance marker.
    const scene = fishingDeps?.getActiveScene?.(); // Used as the parent scene for the live wilderness marker.
    const tile = activeTileAt(col, row); // Used to resolve the exact water surface elevation.
    if (!THREE_NS || !scene || !tile) return null;
    const group = new THREE_NS.Group(); // Used as the pulse root for one frenzy tile marker.
    const outerGeometry = new THREE_NS.RingGeometry(0.27, 0.39, 24); // Used as the broad pale-blue surface ripple.
    const outerMaterial = new THREE_NS.MeshBasicMaterial({ color: 0x75d8ff, transparent: true, opacity: 0.58, side: THREE_NS.DoubleSide, depthWrite: false }); // Used by the broad surface ripple.
    const outer = new THREE_NS.Mesh(outerGeometry, outerMaterial); // Used as the animated outer frenzy ripple.
    const innerGeometry = new THREE_NS.RingGeometry(0.10, 0.16, 18); // Used as the tighter inner disturbance ring.
    const innerMaterial = new THREE_NS.MeshBasicMaterial({ color: 0xd9f7ff, transparent: true, opacity: 0.8, side: THREE_NS.DoubleSide, depthWrite: false }); // Used by the inner disturbance ring.
    const inner = new THREE_NS.Mesh(innerGeometry, innerMaterial); // Used as the counter-pulsing inner frenzy ripple.
    outer.rotation.x = -Math.PI / 2;
    inner.rotation.x = -Math.PI / 2;
    group.add(outer, inner);
    const y = Number(fishingDeps?.tileSurfaceYInArea?.(tile, area)) || 0; // Used to keep the ripple just above the actual plateau water surface.
    group.position.set(col + 0.5, y + 0.04, row + 0.5);
    group.userData.frenzyOuter = outer;
    group.userData.frenzyInner = inner;
    group.userData.phase = Math.random() * Math.PI * 2;
    scene.add(group);
    return { area, col, row, key: tileKey(area, col, row), group };
  }

  function chooseFrenzyTiles(candidates) {
    if (!candidates.length) return [];
    const sorted = [...candidates].sort((a, b) => (a.dist + Math.random() * 3) - (b.dist + Math.random() * 3)); // Used to favor nearby shoreline while keeping event placement unpredictable.
    const seed = sorted[Math.floor(Math.random() * Math.min(8, sorted.length))] || sorted[0]; // Used as the center of a compact multi-tile frenzy patch.
    const wanted = Math.max(FRENZY_CONFIG.tileCount[0], Math.min(FRENZY_CONFIG.tileCount[1], FRENZY_CONFIG.tileCount[0] + Math.floor(Math.random() * (FRENZY_CONFIG.tileCount[1] - FRENZY_CONFIG.tileCount[0] + 1)))); // Used to choose 1-3 frenzy tiles.
    return sorted
      .map(candidate => ({ ...candidate, seedDist: Math.hypot(candidate.col - seed.col, candidate.row - seed.row) }))
      .filter(candidate => candidate.seedDist <= 4)
      .sort((a, b) => a.seedDist - b.seedDist)
      .slice(0, wanted);
  }

  function spawnFrenzyEvent(force = false) {
    observeFrenzyClock(); // Debug spawning and ordinary spawning share the same logical world clock and area.
    if (frenzyState.event) return frenzyState.event;
    const area = fishingDeps?.getCurrentArea?.(); // Used to bind the event to the current wilderness scene.
    if (!fishingZoneForArea(area)) return null;
    const candidates = collectNearbyWaterEdges(); // Used as valid shoreline choices near the player.
    if (!candidates.length) {
      if (!force) frenzyState.spawnDelayHours = FRENZY_CONFIG.retryDelayHours;
      return null;
    }
    const chosen = chooseFrenzyTiles(candidates); // Used as the exact 1-3 shoreline tiles receiving the frenzy bonus.
    const markers = chosen.map(({ col, row }) => buildFrenzyMarker(area, col, row)).filter(Boolean); // Used as the live world visuals and cast-hit lookup records.
    if (!markers.length) return null;
    frenzyState.event = {
      area,
      remainingHours: randomRange(FRENZY_CONFIG.lifetimeHours),
      tiles: markers,
      ageRealSeconds: 0,
    };
    const record = frenzyAreas.get(area); // Store the actual patch and expiry, independent of its meshes.
    if (record && Number.isFinite(frenzyClockHour)) {
      record.event = { expiresAt: frenzyClockHour + frenzyState.event.remainingHours, tiles: markers.map(({col,row})=>({col,row})) };
      record.nextAt = record.event.expiresAt + randomRange(FRENZY_CONFIG.respawnDelayHours);
    }
    fishingDeps?.showToast?.('A fishing frenzy is churning nearby!', true);
    window.__farmLog?.(`[fishing-events] frenzy spawned area=${area} tiles=${markers.map(m => `${m.col},${m.row}`).join('|')} lifetime=${frenzyState.event.remainingHours.toFixed(2)}h`, 'fish');
    return frenzyState.event;
  }

  function frenzyAtReticle() {
    const event = frenzyState.event; // Used as the only active frenzy patch to compare against the fishing target.
    if (!event || event.area !== fishingDeps?.getCurrentArea?.()) return false;
    const reticle = fishingDeps?.getReticleTile?.(); // Used as the exact tile the cast will target.
    if (!reticle) return false;
    const key = tileKey(event.area, reticle.col, reticle.row); // Used to compare the cast tile against the active frenzy tile set.
    return event.tiles.some(tile => tile.key === key);
  }

  function rebaseFrenzyClock(record) {
    if (record?.kind !== 'restore' || !Number.isFinite(frenzyClockHour)) return;
    const from=record.from,to=record.to; // A clock restore changes the epoch, not the time remaining.
    const delta=((to?.day-from?.day)+(to?.time01-from?.time01))*24;
    if(!Number.isFinite(delta))return;
    for(const state of frenzyAreas.values()){
      state.nextAt+=delta;
      if(state.event)state.event.expiresAt+=delta;
    }
    frenzyClockHour+=delta;
  }

  function observeFrenzyClock() {
    const area = fishingDeps?.getCurrentArea?.();
    const hour = window.CalendarSystem?.getAbsoluteGameHour?.(); // Monotonic, including explicit Sleep/Wait and multi-day skips.
    if (!Number.isFinite(hour)) return;
    const identity = String(window.__hobunjiPlayerProfile?.worldId || window.__hobunjiPlayerProfile?.playerId || 'session') + '|' + (window.CalendarSystem?.tothalCycle?.() || 1);
    if (identity !== frenzyClockIdentity || (Number.isFinite(frenzyClockHour) && hour < frenzyClockHour)) {
      clearFrenzyEvent();
      frenzyAreas.clear();
      frenzyClockIdentity = identity;
      // All authored fish-bearing regions begin aging at the same world-clock observation.
      for (const zone of Object.keys(AREA_TO_FISH_ZONE))
        frenzyAreas.set(zone,{nextAt:hour+randomRange(FRENZY_CONFIG.initialDelayHours),event:null});
    }
    frenzyClockHour=hour;
    const changedArea = area !== frenzyState.lastArea;
    if (changedArea) {
      clearFrenzyEvent(true);
      frenzyState.lastArea=area;
      frenzyState.realScanCooldown=0;
    }
    return hour;
  }

  function updateFrenzyClock(dt) {
    const hour=observeFrenzyClock();
    if(!Number.isFinite(hour))return;
    const area=frenzyState.lastArea;
    const record=frenzyAreas.get(area);
    if(!record)return;
    if(record.event && hour>=record.event.expiresAt) {
      clearFrenzyEvent(true);
      record.event=null;
    }
    if(record.event) {
      // Restore unexpired coordinates on re-entry, without retaining the old scene.
      const scene=fishingDeps?.getActiveScene?.();
      if(frenzyState.event?.tiles.some(tile=>tile.group?.parent!==scene))clearFrenzyEvent(true);
      if(!frenzyState.event && scene) {
        const tiles=record.event.tiles.filter(({col,row})=>isWaterEdgeTile(col,row));
        const markers=tiles.map(({col,row})=>buildFrenzyMarker(area,col,row)).filter(Boolean);
        if(markers.length)frenzyState.event={area,remainingHours:record.event.expiresAt-hour,tiles:markers,ageRealSeconds:0};
        else if(!tiles.length)record.event=null; // Terrain was replaced or edited while absent.
      }
      if(frenzyState.event){
        frenzyState.event.remainingHours=record.event.expiresAt-hour;
        frenzyState.event.ageRealSeconds+=dt;
      }
      if(record.event)return;
    }
    frenzyState.spawnDelayHours=record.nextAt-hour;
    frenzyState.realScanCooldown-=dt;
    if(hour>=record.nextAt && frenzyState.realScanCooldown<=0){
      frenzyState.realScanCooldown=.75;
      // Keep the authored nearby-shore placement and avoid global water-tile scans.
      if(!spawnFrenzyEvent(false))record.nextAt=hour+FRENZY_CONFIG.retryDelayHours;
    }
  }

  function animateFrenzyMarkers() {
    const event = frenzyState.event; // Used as the marker set to pulse this frame.
    if (!event) return;
    const t = event.ageRealSeconds; // Used as the continuous phase source for water-ripple animation.
    event.tiles.forEach((tile, index) => {
      const group = tile.group; // Used as the transform root for this tile's ripple pair.
      if (!group) return;
      const phase = t * 3.4 + group.userData.phase + index * 0.7; // Used to desynchronize nearby frenzy tiles.
      const scale = 0.92 + Math.sin(phase) * 0.12; // Used to make the disturbance visibly pulse instead of reading as static geometry.
      group.scale.setScalar(scale);
      if (group.userData.frenzyOuter?.material) group.userData.frenzyOuter.material.opacity = 0.42 + (Math.sin(phase) + 1) * 0.12;
      if (group.userData.frenzyInner?.material) group.userData.frenzyInner.material.opacity = 0.58 + (Math.cos(phase * 1.3) + 1) * 0.12;
    });
  }

  function rarityMultiplierForCast(rarity, baseMultiplierFn) {
    const base = typeof baseMultiplierFn === 'function' ? Number(baseMultiplierFn(rarity)) || 1 : 1; // Used to preserve skill/perk rarity modifiers already supplied by game.js.
    if (!currentCastFrenzy) return base;
    const frenzy = FRENZY_CONFIG.rarityMultiplier[String(rarity || '').toLowerCase()] ?? 1; // Used to shift frenzy catches away from commons and toward uncommon/rare fish.
    return base * frenzy;
  }

  function boostedFishingStars(baseStars) {
    const stars = clamp(Math.round(Number(baseStars) || 1), 1, 5); // Used as the original shared 1-5 quality roll.
    if (!currentCastFrenzy) return stars;
    const bonus = Math.random() < FRENZY_CONFIG.qualityBonusChance ? 2 : 1; // Used to guarantee at least +1 quality, with a smaller chance of +2.
    return clamp(stars + bonus, 1, 5);
  }

  function pointOnRing(angleDeg, radius) {
    const rad = (angleDeg - 90) * Math.PI / 180; // Used to match fishing-minigame.js's 0deg=top polar convention.
    return { x: 160 + Math.cos(rad) * radius, y: 160 + Math.sin(rad) * radius };
  }

  function pointSegmentDistance(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1; // Used as the spear segment X axis for Gullet collision.
    const dy = y2 - y1; // Used as the spear segment Y axis for Gullet collision.
    const lengthSq = dx * dx + dy * dy; // Used to avoid division by zero on stationary spear-tip frames.
    if (lengthSq <= 0.0001) return Math.hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / lengthSq, 0, 1); // Used to project the Gullet onto the current spear-tip segment.
    return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
  }

  function gulletSilhouetteSize() {
    const entries = Array.isArray(window.FishCatalog?.entries) ? window.FishCatalog.entries : []; // Used to read the authored species width scales instead of hard-coding a specific current fish.
    const maxWidthScale = entries.reduce((max, entry) => Math.max(max, Number(entry?.minigameScaleX ?? entry?.minigameScale ?? 1) || 1), 1); // Used as the widest existing authored fish width multiplier.
    const width = GULLET_CONFIG.silhouetteBaseWidth * maxWidthScale * GULLET_CONFIG.silhouetteWidthMultiplier; // Used to make the Gullet exactly twice the widest authored fish body width.
    const height = width * (GULLET_CONFIG.silhouetteBaseHeight / GULLET_CONFIG.silhouetteBaseWidth); // Used to preserve the existing silhouette asset's aspect ratio.
    return { width, height, maxWidthScale };
  }

  function gulletDriftMultiplier() {
    return 1 - Math.min(0.6, (window.PerkSystem?.rank('fishing', 'decreaseGulletDriftSpeed') || 0) * 0.12); // Decrease Gullet Fish Drift Speed perk.
  }

  function setGulletLocomotionPhase(phase, state = gulletState, speedMultiplier = gulletDriftMultiplier()) {
    const sprinting = phase === 'sprint'; // Used to switch between the exhausted recovery bout and the erratic sprint bout.
    state.locomotionPhase = sprinting ? 'sprint' : 'recovery';
    state.locomotionPhaseRemaining = randomRange(sprinting ? GULLET_CONFIG.sprintDurationSec : GULLET_CONFIG.recoveryDurationSec);
    const speed = randomRange(sprinting ? GULLET_CONFIG.sprintSpeedDegPerSec : GULLET_CONFIG.recoverySpeedDegPerSec) * speedMultiplier; // Used as this bout's ring travel speed.
    state.orbitSpeedDegPerSec = speed * state.orbitDirection;
    state.sprintFlipRemaining = sprinting ? randomRange(GULLET_CONFIG.sprintFlipIntervalSec) : Infinity;
  }

  function updateGulletLocomotion(dt, state = gulletState, speedMultiplier = gulletDriftMultiplier()) {
    state.locomotionPhaseRemaining -= dt;
    if (state.locomotionPhaseRemaining <= 0) {
      setGulletLocomotionPhase(state.locomotionPhase === 'sprint' ? 'recovery' : 'sprint', state, speedMultiplier);
    }
    if (state.locomotionPhase === 'sprint') {
      state.sprintFlipRemaining -= dt;
      if (state.sprintFlipRemaining <= 0) {
        state.orbitDirection *= -1;
        state.orbitSpeedDegPerSec = randomRange(GULLET_CONFIG.sprintSpeedDegPerSec) * speedMultiplier * state.orbitDirection; // Used to make each sprint reversal slightly different instead of metronomic.
        state.sprintFlipRemaining = randomRange(GULLET_CONFIG.sprintFlipIntervalSec);
      }
    }
    state.angleDeg = (state.angleDeg + state.orbitSpeedDegPerSec * dt + 360) % 360;
  }

  window.FishingMovement = Object.freeze({
    config: GULLET_CONFIG,
    startPatrol: setGulletLocomotionPhase,
    updatePatrol: updateGulletLocomotion,
  }); // Ordinary rare fish reuse the Gullet's authoritative sprint/recovery and reversal behavior.

  function gulletColorSpriteDataUrl() {
    const canvas = document.createElement('canvas'); // Used to render the surfaced non-silhouette Gullet Fish sprite without requiring a new binary asset.
    canvas.width = 112;
    canvas.height = 58;
    const ctx = canvas.getContext('2d'); // Used to paint the simple authored-color placeholder sprite.
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#4f6d5b';
    ctx.strokeStyle = '#17251f';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(58, 29, 39, 20, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#80987b';
    ctx.beginPath();
    ctx.ellipse(61, 35, 29, 10, 0, 0, Math.PI);
    ctx.fill();
    ctx.fillStyle = '#4f6d5b';
    ctx.strokeStyle = '#17251f';
    ctx.beginPath();
    ctx.moveTo(21, 28); ctx.lineTo(4, 12); ctx.lineTo(7, 32); ctx.lineTo(4, 48); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#d9d7b5';
    ctx.beginPath(); ctx.arc(86, 23, 5.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#131a16';
    ctx.beginPath(); ctx.arc(88, 23, 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#17251f';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(91, 34, 9, 0.15, 1.65); ctx.stroke();
    return canvas.toDataURL('image/png');
  }

  function ensureGulletRingDom() {
    if (gulletState.ringGroup?.isConnected) return true;
    const ringWrap = document.getElementById('fishRingWrap'); // Used as the existing fishing SVG host for the secondary ring.
    const svg = ringWrap?.querySelector('svg'); // Used to append Gullet visuals in the same 320x320 coordinate system as the spear bridge.
    if (!svg) return false;
    const ns = 'http://www.w3.org/2000/svg'; // Used to create SVG elements without HTML namespace mismatches.
    const group = document.createElementNS(ns, 'g'); // Used as the removable root for all in-ring Gullet visuals.
    group.setAttribute('id', 'gulletEncounterGroup');
    const ring = document.createElementNS(ns, 'circle'); // Used as the extra outer patrol ring requested for Gullet encounters.
    ring.setAttribute('cx', '160'); ring.setAttribute('cy', '160'); ring.setAttribute('r', String(GULLET_CONFIG.ringRadius));
    ring.setAttribute('fill', 'none'); ring.setAttribute('stroke', 'rgba(166,207,180,0.48)'); ring.setAttribute('stroke-width', '3'); ring.setAttribute('stroke-dasharray', '7 5');
    const fish = document.createElementNS(ns, 'g'); // Used as the moving transform root for the Gullet silhouette.
    fish.setAttribute('id', 'gulletFishSilhouette');
    const visual = document.createElementNS(ns, 'g'); // Used to mirror the existing left-facing fish silhouette so positive heading points forward.
    visual.setAttribute('transform', 'scale(-1 1)');
    const silhouette = gulletSilhouetteSize(); // Used to size the Gullet at exactly twice the widest existing authored species.
    const body = document.createElementNS(ns, 'image'); // Used as the exact existing fish body silhouette asset.
    body.setAttribute('href', 'assets/hud/fish_silhouette-body.png');
    body.setAttribute('x', (-silhouette.width / 2).toFixed(2));
    body.setAttribute('y', (-silhouette.height / 2).toFixed(2));
    body.setAttribute('width', silhouette.width.toFixed(2));
    body.setAttribute('height', silhouette.height.toFixed(2));
    body.setAttribute('preserveAspectRatio', 'none');
    const whiskers = document.createElementNS(ns, 'image'); // Used as the matching existing whisker silhouette layer.
    whiskers.setAttribute('href', 'assets/hud/fish_silhouette-whiskers.png');
    whiskers.setAttribute('x', (-silhouette.width / 2).toFixed(2));
    whiskers.setAttribute('y', (-silhouette.height / 2).toFixed(2));
    whiskers.setAttribute('width', silhouette.width.toFixed(2));
    whiskers.setAttribute('height', silhouette.height.toFixed(2));
    whiskers.setAttribute('preserveAspectRatio', 'none');
    visual.append(body, whiskers);
    fish.appendChild(visual);
    group.append(ring, fish);
    svg.appendChild(group);
    gulletState.ringGroup = group;
    gulletState.ringFish = fish;
    return true;
  }

  function removeGulletRingDom() {
    gulletState.ringGroup?.remove();
    gulletState.ringGroup = null;
    gulletState.ringFish = null;
  }

  function removeSurfaceSprite() {
    gulletState.surfaceSprite?.remove();
    gulletState.surfaceSprite = null;
  }

  function resetGulletEncounter() {
    removeGulletRingDom();
    removeSurfaceSprite();
    gulletState.pendingForCast = false;
    gulletState.tier = null;
    gulletState.ownerCast = null;
    gulletState.mode = 'none';
    gulletState.orbitDirection = 1;
    gulletState.locomotionPhase = 'sprint';
    gulletState.locomotionPhaseRemaining = 0;
    gulletState.sprintFlipRemaining = 0;
    gulletState.dashStart = null;
    gulletState.dashEnd = null;
    gulletState.surfaceStart = null;
    gulletState.surfaceEnd = null;
    gulletState.surfaceElapsed = 0;
    gulletState.treasureGranted = false;
  }

  function startGulletEncounter() {
    const cast = window.Fishing?.state; // Real active cast, not a lingering flag on an old encounter.
    if (!currentCastFrenzy || !cast?.frenzyActive || cast.phase !== 'active' || gulletState.mode !== 'none') return false;
    if (!ensureGulletRingDom()) return false;
    gulletState.tier = window.WildTreasure?.rollTreasureTier?.(Math.random) ?? 1;
    gulletState.ownerCast = cast;
    const label = gulletTierLabel(); // Announce the tier once, not on animation frames.
    gulletState.ringGroup?.setAttribute?.('aria-label', label);
    fishingDeps?.showToast?.(label + ' appeared!', true);
    gulletState.mode = 'orbit';
    gulletState.pendingForCast = false;
    gulletState.angleDeg = Math.random() * 360;
    gulletState.orbitDirection = Math.random() < 0.5 ? -1 : 1;
    setGulletLocomotionPhase('sprint');
    gulletState.dashCooldownSec = randomRange(GULLET_CONFIG.dashCooldownSec);
    const start = pointOnRing(gulletState.angleDeg, GULLET_CONFIG.ringRadius); // Used as the initial patrol position.
    gulletState.x = start.x;
    gulletState.y = start.y;
    window.__farmLog?.('[fishing-events] Gullet Fish encounter started', 'fish');
    return true;
  }

  function beginGulletDash(hooked = false) {
    const start = pointOnRing(gulletState.angleDeg, GULLET_CONFIG.ringRadius); // Used as one end of the guaranteed center-crossing dash chord.
    const endAngle = (gulletState.angleDeg + 180) % 360; // Used to guarantee the dash crosses the exact center pool.
    const end = pointOnRing(endAngle, GULLET_CONFIG.ringRadius); // Used as the opposite endpoint of the center-crossing dash.
    gulletState.mode = hooked ? 'hookedDash' : 'dash';
    gulletState.dashT = 0;
    gulletState.dashDurationSec = randomRange(GULLET_CONFIG.dashDurationSec);
    gulletState.dashStart = start;
    gulletState.dashEnd = end;
    gulletState.angleDeg = endAngle;
  }

  function screenPointFromFishingSvg(x, y) {
    const ringWrap = document.getElementById('fishRingWrap'); // Used to convert a 320x320 fishing-ring point into canvasWrap pixel coordinates.
    const canvasWrap = document.getElementById('canvasWrap'); // Used as the stable overlay parent for the surfaced fish.
    if (!ringWrap || !canvasWrap) return null;
    const ringRect = ringWrap.getBoundingClientRect(); // Used to scale fishing SVG coordinates into screen pixels.
    const canvasRect = canvasWrap.getBoundingClientRect(); // Used to convert viewport pixels into canvasWrap-local coordinates.
    return {
      x: ringRect.left - canvasRect.left + (x / 320) * ringRect.width,
      y: ringRect.top - canvasRect.top + (y / 320) * ringRect.height,
      width: canvasRect.width,
      height: canvasRect.height,
    };
  }

  function surfaceGullet() {
    const screen = screenPointFromFishingSvg(gulletState.x, gulletState.y); // Used as the start position for the base-speed-adjusted surface escape.
    if (!screen) { resetGulletEncounter(); return; }
    removeGulletRingDom();
    const canvasWrap = document.getElementById('canvasWrap'); // Used as the parent that keeps the surfaced sprite visible even when the fishing ring hides on a main catch.
    const sprite = document.createElement('img'); // Used as the non-silhouette surfaced Gullet Fish sprite.
    sprite.src = gulletColorSpriteDataUrl();
    sprite.alt = 'Gullet Fish';
    sprite.style.cssText = 'position:absolute;width:92px;height:auto;z-index:44;pointer-events:none;transform:translate(-50%,-50%);filter:drop-shadow(0 2px 2px rgba(0,0,0,.55));';
    canvasWrap?.appendChild(sprite);
    const side = Math.floor(Math.random() * 4); // Used to choose the edge the surfaced fish will escape toward.
    const margin = 38; // Used to keep the fish visible until the end of the full surface drift.
    const end = side === 0 ? { x: margin, y: screen.y } : side === 1 ? { x: Math.max(margin, screen.width - margin), y: screen.y } : side === 2 ? { x: screen.x, y: margin } : { x: screen.x, y: Math.max(margin, screen.height - margin) }; // Used as the surface-escape destination.
    gulletState.mode = 'surface';
    gulletState.surfaceSprite = sprite;
    gulletState.surfaceStart = { x: screen.x, y: screen.y };
    gulletState.surfaceEnd = end;
    gulletState.surfaceElapsed = 0;
    updateSurfaceSpritePosition();
    fishingDeps?.showToast?.('The Gullet Fish broke loose! Land the main fish before it drifts away.', true);
  }

  function updateSurfaceSpritePosition() {
    if (!gulletState.surfaceSprite || !gulletState.surfaceStart || !gulletState.surfaceEnd) return;
    const t = clamp(gulletState.surfaceElapsed / GULLET_CONFIG.escapeSeconds, 0, 1); // Used as the exact base-speed-adjusted surface escape lerp fraction.
    const x = gulletState.surfaceStart.x + (gulletState.surfaceEnd.x - gulletState.surfaceStart.x) * t; // Used as the current surfaced X position.
    const y = gulletState.surfaceStart.y + (gulletState.surfaceEnd.y - gulletState.surfaceStart.y) * t; // Used as the current surfaced Y position.
    gulletState.surfaceSprite.style.left = `${x}px`;
    gulletState.surfaceSprite.style.top = `${y}px`;
    const flip = gulletState.surfaceEnd.x < gulletState.surfaceStart.x ? -1 : 1; // Used to face the sprite roughly toward its escape edge.
    gulletState.surfaceSprite.style.transform = `translate(-50%,-50%) scaleX(${flip})`;
  }

  function gulletTierLabel() {
    const tier = gulletState.tier || 1;
    const name = window.WildTreasure?.TREASURE_TIERS?.[tier]?.label;
    return name ? `Tier ${tier} Gullet Fish (${name} treasure)` : `Tier ${tier} Gullet Fish`;
  }

  function grantGulletTreasure() {
    if (gulletState.treasureGranted) return false;
    const treasure = window.WildTreasure; // Same tier table, MetalRarity, combat manuals and rich bundle as buried chests.
    const bundle = treasure?.rollTreasureBundle?.(gulletState.tier || 1, 'gulletFish');
    if (!bundle) {
      fishingDeps?.showToast?.('The Gullet Fish had treasure, but the treasure pool was unavailable.', false);
      window.__farmLog?.('[fishing-events] Gullet treasure grant failed: WildTreasure deps unavailable', 'fish');
      return false;
    }
    // Set the receipt before any mutation: a reentrant reward callback must not pay twice.
    gulletState.treasureGranted = true;
    const parts = treasure?.grantTreasureBundle?.(bundle, 'gulletFish');
    if (!parts) return false;
    treasure.refreshTreasureInventory?.();
    // Roll at the retrieval owner: FishCatalog replaces early Fishing accessors,
    // and display text must not determine whether a weapon is awarded.
    const discovery = window.WeaponDiscoveryRewards; // Used to grant through the shared persistent weapon/bronzeworks path.
    const reward = discovery?.rollSource?.('gulletFish'); // Used to append a successfully granted weapon to the catch summary.
    if (reward) parts.push(reward.label || reward.shapeKey);
    lastGulletDiscovery = reward ? `Received ${reward.label || reward.shapeKey}` : discovery ? 'No new weapon (already owned or roll missed)' : 'Weapon reward system unavailable';
    if (window.Fishing?.state) {
      window.Fishing.state.gulletRewards = parts.length ? parts.slice() : ['Nothing this time'];
      window.Fishing.state.gulletTierLabel = gulletTierLabel(); // Catch screen retains the tier after encounter teardown.
    }
    // The core catch view reads this cast's rewards when it opens; no second UI rebuild is needed.
    fishingDeps?.showToast?.(`${gulletTierLabel()}: ${parts.length ? parts.join(', ') : 'nothing this time'}`, true);
    window.__farmLog?.(`[fishing-events] Gullet treasure granted: ${parts.join(', ')}`, 'fish');
    // Ordinary catch XP can save before the Gullet bundle exists. Capture the complete
    // reward once, including clothes and bound relics, rather than saving per item.
    const saved = window.HobunjiRuntimeSave?.flushNow?.({ reason: 'gullet-fish-retrieved' });
    if (saved && (saved.ok === false || saved.captured === false)) {
      fishingDeps?.showToast?.('Gullet treasure received, but saving was not confirmed. Check Save Diagnostics.', false);
      window.__farmLog?.('[fishing-events] Gullet reward save unconfirmed', 'warn');
    }
    return true;
  }

  function playGulletHandRetrieval() {
    const granted = grantGulletTreasure(); // Grant first; the optional pickup visual cannot prevent receipt of earned loot.
    const sprite = gulletState.surfaceSprite; // Used as the visual pickup target for the placeholder hand animation.
    if (!sprite) return granted;
    const canvasWrap = document.getElementById('canvasWrap'); // Used as the parent for the temporary placeholder hand.
    const hand = document.createElement('div'); // Used as the explicitly temporary hand-retrieval animation placeholder.
    hand.textContent = '🤚';
    hand.setAttribute('aria-hidden', 'true');
    hand.style.cssText = 'position:absolute;right:4%;bottom:3%;z-index:45;font-size:54px;pointer-events:none;transform-origin:center;';
    canvasWrap?.appendChild(hand);
    const spriteRect = sprite.getBoundingClientRect(); // Used to target the hand animation at the surfaced Gullet position.
    const canvasRect = canvasWrap?.getBoundingClientRect(); // Used to convert the target into canvas-local movement.
    if (hand.animate && canvasRect) {
      const targetX = spriteRect.left + spriteRect.width * 0.5 - (canvasRect.left + canvasRect.width * 0.96); // Used as the hand's horizontal travel toward the fish.
      const targetY = spriteRect.top + spriteRect.height * 0.5 - (canvasRect.top + canvasRect.height * 0.97); // Used as the hand's vertical travel toward the fish.
      const animation = hand.animate([
        { transform: 'translate(0,0) rotate(-16deg) scale(0.8)' },
        { transform: `translate(${targetX}px,${targetY}px) rotate(8deg) scale(1.05)` },
      ], { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' }); // Used as the placeholder reach-and-grab motion.
      animation.onfinish = () => { sprite.remove(); hand.remove(); };
    } else {
      sprite.remove();
      hand.remove();
    }
    return granted;
  }

  function retrieveGulletAfterMainCatch(cast) {
    // Called synchronously from the successful catch owner, before the catch view opens.
    if (!cast || cast !== window.Fishing?.state || cast !== gulletState.ownerCast || !cast.frenzyActive || !currentCastFrenzy || cast.phase !== 'active') return false;
    if (gulletState.mode !== 'surface' || gulletState.surfaceElapsed >= GULLET_CONFIG.escapeSeconds) {
      removeGulletRingDom();removeSurfaceSprite();gulletState.pendingForCast=false;gulletState.mode='escaped';
      return false;
    }
    gulletState.mode = 'retrieved';
    try { return !!playGulletHandRetrieval(); }
    catch (error) {
      // Keep the ordinary caught fish and its view usable even if an optional
      // treasure callback or presentation asset is broken. Do not retry a partial grant.
      window.__farmLog?.('[fishing-events] Gullet retrieval failed: ' + String(error?.message || error), 'warn');
      fishingDeps?.showToast?.('Gullet retrieval encountered an error. Check Fishing Diagnostics.', false);
      return false;
    }
  }

  function updateGullet(dt, fishingState) {
    if (!fishingState) return;
    if (gulletState.pendingForCast && fishingState.phase === 'active' && gulletState.mode === 'none') startGulletEncounter();
    if (gulletState.mode === 'none' || gulletState.mode === 'retrieved' || gulletState.mode === 'escaped') return;

    if (gulletState.mode === 'orbit') {
      updateGulletLocomotion(dt);
      const pos = pointOnRing(gulletState.angleDeg, GULLET_CONFIG.ringRadius); // Used as the current patrol position on the Gullet ring.
      gulletState.x = pos.x;
      gulletState.y = pos.y;
      gulletState.dashCooldownSec -= dt;
      if (gulletState.dashCooldownSec <= 0) beginGulletDash(false);
    } else if (gulletState.mode === 'dash' || gulletState.mode === 'hookedDash') {
      const previousT = gulletState.dashT; // Used to detect the exact frame the hooked fish crosses the center pool.
      gulletState.dashT = clamp(gulletState.dashT + dt / Math.max(0.01, gulletState.dashDurationSec), 0, 1);
      const t = gulletState.dashT; // Used as the linear center-crossing beeline fraction.
      gulletState.x = gulletState.dashStart.x + (gulletState.dashEnd.x - gulletState.dashStart.x) * t;
      gulletState.y = gulletState.dashStart.y + (gulletState.dashEnd.y - gulletState.dashStart.y) * t;
      if (gulletState.mode === 'hookedDash' && previousT < 0.5 && t >= 0.5) {
        surfaceGullet();
        return;
      }
      if (t >= 1) {
        gulletState.mode = 'orbit';
        gulletState.dashCooldownSec = randomRange(GULLET_CONFIG.dashCooldownSec);
      }
    } else if (gulletState.mode === 'surface') {
      gulletState.surfaceElapsed += dt;
      updateSurfaceSpritePosition();
      if (gulletState.surfaceElapsed >= GULLET_CONFIG.escapeSeconds) {
        removeSurfaceSprite();
        gulletState.mode = 'escaped';
        fishingDeps?.showToast?.('The Gullet Fish drifted away.', false);
      }
      return;
    }

    if (gulletState.ringFish) {
      const tangentAngle = gulletState.mode === 'orbit' ? gulletState.angleDeg + (gulletState.orbitSpeedDegPerSec >= 0 ? 90 : -90) : Math.atan2(gulletState.dashEnd.y - gulletState.dashStart.y, gulletState.dashEnd.x - gulletState.dashStart.x) * 180 / Math.PI; // Used to orient the reused silhouette along patrol/dash motion.
      gulletState.ringFish.setAttribute('transform', `translate(${gulletState.x.toFixed(2)} ${gulletState.y.toFixed(2)}) rotate(${tangentAngle.toFixed(2)})`);
    }

    const bridge = fishingState.bridge; // Used to compare the live spear-tip path against the independent Gullet collider.
    if ((gulletState.mode === 'orbit' || gulletState.mode === 'dash') && bridge?.spearActive) {
      const distance = pointSegmentDistance(gulletState.x, gulletState.y, bridge.prevTipX, bridge.prevTipY, bridge.tipX, bridge.tipY); // Used as the swept spear/Gullet collision distance.
      if (distance <= GULLET_CONFIG.hitRadius) {
        window.AudioSystem?.playCombatSfxKey?.('harpoonHit');
        if (gulletState.mode === 'dash' && gulletState.dashT >= 0.5) {
          surfaceGullet();
        } else if (gulletState.mode === 'dash') {
          gulletState.mode = 'hookedDash';
        } else {
          beginGulletDash(true);
        }
        fishingDeps?.showToast?.('Gullet Fish hooked! It is diving through the center!', true);
      }
    }
  }

  function wrapFishingApi(api) {
    if (!api?.init || api.__fishingEventsWrapped) return api;
    const originalInit = api.init; // Used to preserve FishCatalog's existing Fishing.init wrapper.
    const originalBeginCast = api.beginCast; // Used to preserve the core cast/bait/camera pipeline.
    api.init = injectedDeps => {
      const originalRareMultiplier = injectedDeps?.rareFishWeightMultiplier; // Used to preserve existing skill/perk rarity weighting beneath Frenzy's modifier.
      const originalRollStars = injectedDeps?.rollItemStars; // Used to preserve the shared 1-5 quality roll beneath Frenzy's bonus.
      const decorated = { // Used as the minimally decorated dependency bag passed through FishCatalog into the core minigame.
        ...(injectedDeps || {}),
        rareFishWeightMultiplier: rarity => rarityMultiplierForCast(rarity, originalRareMultiplier),
        rollItemStars: source => {
          const baseStars = typeof originalRollStars === 'function' ? originalRollStars(source) : 1; // Used as the untouched shared quality roll for non-fishing sources and the Frenzy baseline.
          return currentCastFrenzy && source === 'fishing' ? boostedFishingStars(baseStars) : baseStars;
        },
      };
      clearFrenzyEvent();
      fishingDeps = decorated;
      frenzyAreas.clear(); frenzyClockIdentity = null; frenzyClockHour = null;
      frenzyState.lastArea=null; frenzyState.realScanCooldown=0;
      unsubscribeFrenzyClock?.();
      unsubscribeFrenzyClock=window.CalendarSystem?.onClockAdvance?.(rebaseFrenzyClock);
      return originalInit.call(api, decorated);
    };
    if (typeof originalBeginCast === 'function') {
      api.beginCast = (...args) => {
        resetGulletEncounter(); // A new cast cannot inherit an escaped or pending previous Gullet.
        const priorState = api.state;
        updateFrenzyClock(0); // A same-frame cast after arrival/skip uses current logical frenzy state.
        currentCastFrenzy = frenzyAtReticle();
        const gulletSpawnChance = Math.min(0.9, GULLET_CONFIG.spawnChance * (1 + (window.PerkSystem?.rank('fishing', 'increaseGulletSpawnRate') || 0) * 0.35)); // Increase Gullet Fish Spawn Rate perk.
        const result = originalBeginCast.apply(api, args); // Used to run the untouched fish selection/cast setup after Frenzy state is known.
        const state = api.state; // Used to shorten only this cast's existing bite timer when the target is a Frenzy tile.
        if (state && state !== priorState && currentCastFrenzy) {
          gulletState.pendingForCast = forceNextGullet || Math.random() < gulletSpawnChance;
          forceNextGullet = false;
          state.biteAt = Math.max(0.15, Number(state.biteAt || 0) * FRENZY_CONFIG.biteTimeMultiplier);
          state.frenzyActive = true;
          fishingDeps?.showToast?.('Fishing Frenzy: faster bites, rarer fish, better quality!', true);
        }
        if (!state || state === priorState) currentCastFrenzy = false;
        return result;
      };
    }
    Object.defineProperty(api, '__fishingEventsWrapped', { value: true, configurable: true });
    return api;
  }

  function hookFishingAssignment() {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'Fishing'); // Used to layer this feature wrapper on top of FishCatalog's existing accessor without replacing its behavior.
    if (descriptor?.get && descriptor?.set && descriptor.configurable) {
      Object.defineProperty(window, 'Fishing', {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: () => descriptor.get.call(window),
        set: value => {
          descriptor.set.call(window, value);
          wrapFishingApi(descriptor.get.call(window));
        },
      });
      wrapFishingApi(descriptor.get.call(window));
      return;
    }
    if (window.Fishing) wrapFishingApi(window.Fishing);
  }

  function debugEnabled() {
    const query = new URLSearchParams(window.location?.search || ''); // Used to let mobile testers enable the panel with ?fishingDebug=1.
    let stored = false; // Used as the safe localStorage fallback for persistent mobile debugging.
    try { stored = window.localStorage?.getItem('hobunjiFishingDebug') === '1'; } catch (_) {}
    return query.get('fishingDebug') === '1' || stored;
  }

  function forceFrenzyNow() {
    observeFrenzyClock();
    clearFrenzyEvent();
    frenzyState.spawnDelayHours=0;
    return spawnFrenzyEvent(true);
  }

  function ensureDebugPanel() {
    if (!debugEnabled() || debugPanel) return;
    debugPanel = document.createElement('div');
    debugPanel.id = 'fishingFeatureDebug';
    debugPanel.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9999;background:rgba(9,18,22,.88);color:#dff7ff;border:1px solid rgba(130,220,255,.5);border-radius:7px;padding:7px;font:11px/1.35 monospace;max-width:300px;pointer-events:auto;';
    debugPanel.innerHTML = '<div data-status>Fishing events: booting…</div><div style="display:flex;gap:5px;margin-top:5px"><button data-force-frenzy>Force Frenzy</button><button data-force-gullet>Next Gullet</button></div>';
    debugPanel.querySelector('[data-force-frenzy]')?.addEventListener('click', () => {
      const spawned = forceFrenzyNow(); // Used to give mobile testers a deterministic Frenzy spawn attempt without console access.
      if (!spawned) fishingDeps?.showToast?.('No nearby wilderness water-edge tile found for Frenzy.', false);
    });
    debugPanel.querySelector('[data-force-gullet]')?.addEventListener('click', () => {
      forceNextGullet = true;
      const state = window.Fishing?.state; // Used to spawn immediately if the spear ring is already active, otherwise arm the next cast.
      if (state?.phase === 'active' && state.frenzyActive && currentCastFrenzy && gulletState.mode === 'none') {
        gulletState.pendingForCast = true;
        if (startGulletEncounter()) forceNextGullet = false;
      } else fishingDeps?.showToast?.('Gullet Fish armed for the next frenzy cast.', true);
    });
    document.body.appendChild(debugPanel);
  }

  function updateDebugPanel() {
    if (!debugPanel) return;
    const event = frenzyState.event; // Used to summarize active Frenzy tile/lifetime state in the mobile debug panel.
    const status = debugPanel.querySelector('[data-status]'); // Used as the single compact status text target.
    if (!status) return;
    const gulletMotion = gulletState.mode === 'orbit' ? `/${gulletState.locomotionPhase} ${Math.max(0, gulletState.locomotionPhaseRemaining).toFixed(1)}s` : ''; // Used to expose the current sprint/recovery bout without requiring devtools.
    const discoveryStatus = ` | weapon=${lastGulletDiscovery} | latest change=Frenzy-only tiered Gullet; same-catch reward + save`; // Used to expose the reward hookup and latest change without devtools.
    const fish = window.Fishing?.state; // Current rarity and dive timing are visible in the existing mobile debug panel.
    const motionStatus = fish?.fish ? ` | fish=${fish.fishDef?.rarity || 'common'}/${fish.fish.patrol?.locomotionPhase || fish.fishClass} | dive=${fish.dive?.active ? fish.dive.timer.toFixed(2) + '/' + fish.dive.lastDuration.toFixed(2) + 's' : 'surface'}` : '';
    const text = `Fishing events | area=${fishingDeps?.getCurrentArea?.() || '—'} | frenzy=${event ? `${event.tiles.map(t => `${t.col},${t.row}`).join(';')} ${event.remainingHours.toFixed(2)}h` : `none (${frenzyState.spawnDelayHours.toFixed(2)}h)`} | castFrenzy=${currentCastFrenzy ? 'yes' : 'no'} | gullet=${gulletState.mode}${gulletState.tier ? '/T'+gulletState.tier : ''}${gulletMotion}${gulletState.mode === 'surface' ? ` ${Math.max(0, GULLET_CONFIG.escapeSeconds - gulletState.surfaceElapsed).toFixed(1)}s` : ''}${discoveryStatus}${motionStatus}`;
    if (status.textContent !== text) status.textContent = text;
  }

  function featureLoop(nowMs) {
    const dt = clamp((nowMs - featureLoopLastMs) / 1000, 0, 0.1); // Used as bounded real-time animation dt so tab-resume cannot teleport Gullet instantly.
    featureLoopLastMs = nowMs;
    if (fishingDeps) {
      updateFrenzyClock(dt);
      animateFrenzyMarkers();
      const state = window.Fishing?.state || null; // Used as the live main-fishing state observed by the independent Gullet state machine.
      if (state?.phase === 'active') updateGullet(dt, state); // A caught/closed cast cannot gain another hit or run down the escape clock.
      if (!state && (previousFishingState || gulletState.ownerCast || currentCastFrenzy)) {
        currentCastFrenzy = false;
        resetGulletEncounter();
      }
      previousFishingState = state;
      ensureDebugPanel();
      updateDebugPanel();
    }
  }

  window.FishingFeatureDebug = { // Used by dev tools/tests as a console-independent inspection/force seam.
    status: () => ({
      area: fishingDeps?.getCurrentArea?.() || null,
      frenzy: frenzyState.event ? { area: frenzyState.event.area, remainingHours: frenzyState.event.remainingHours, tiles: frenzyState.event.tiles.map(tile => ({ col: tile.col, row: tile.row })) } : null,
      currentCastFrenzy,
      gulletMode: gulletState.mode,
      gulletTier: gulletState.tier,
      gulletPending: gulletState.pendingForCast,
      lastGulletDiscovery,
      baseEscapeSeconds: GULLET_CONFIG.baseEscapeSeconds,
      escapeSeconds: GULLET_CONFIG.escapeSeconds,
      maxDiveSeconds: GULLET_CONFIG.baseEscapeSeconds * 0.8,
      gulletLocomotionPhase: gulletState.mode === 'orbit' ? gulletState.locomotionPhase : null,
      gulletLocomotionRemaining: gulletState.mode === 'orbit' ? gulletState.locomotionPhaseRemaining : null,
      gulletEscapeRemaining: gulletState.mode === 'surface' ? Math.max(0, GULLET_CONFIG.escapeSeconds - gulletState.surfaceElapsed) : null,
    }),
    forceFrenzy: () => !!forceFrenzyNow(),
    forceGullet: () => { forceNextGullet = true; return true; },
    clearFrenzy: () => clearFrenzyEvent(),
  };

  window.FishingEvents = Object.freeze({ onMainCatch: retrieveGulletAfterMainCatch }); // Synchronous main-fish resolution seam.
  hookFishingAssignment();
  window.RuntimeFrameScheduler.register('fishing-events-feature-loop', frameContext => {
    featureLoop(Number(frameContext?.timestamp) || performance.now());
  }, {
    owner: 'FishingFeatureDebug',
    description: 'Drives Frenzy-event timers and Gullet fish AI/animation.',
  });
})();
