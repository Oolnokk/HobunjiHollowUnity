(() => {
  'use strict';

  const navigationCompassScriptUrl = document.currentScript?.src || ''; // Used to resolve a cache-busted wilderness-map retry beside this already-loaded module.
  const wildernessMapFallbackState = { deps: null, retryStarted: false, retryFinished: false, messages: new Set() }; // Used to preserve game init state and avoid duplicate recovery diagnostics while the required map module is unavailable.

  function reportWildernessMapLoadIssue(message, level = 'warn') {
    if (wildernessMapFallbackState.messages.has(message)) return;
    wildernessMapFallbackState.messages.add(message);
    const text = `[wilderness-map-load] ${message}`; // Used by the in-game debug log and console so mobile reports identify the missing dependency directly.
    if (typeof window.__farmLog === 'function') window.__farmLog(text, level);
    else (level === 'error' ? console.error : console.warn)(text);
  }

  function retryWildernessMapModule(fallback) {
    if (wildernessMapFallbackState.retryStarted || window.WildernessMap !== fallback) return;
    wildernessMapFallbackState.retryStarted = true;
    const baseUrl = navigationCompassScriptUrl
      ? new URL('.', navigationCompassScriptUrl)
      : new URL('js/', document.baseURI); // Used to retry from the same runtime directory even when the game is hosted below a nested path.
    const retryScript = document.createElement('script'); // Used for one cache-busted recovery attempt after the parser-time wilderness-map script was missed.
    retryScript.src = new URL('wilderness-map.js?v=20261210tileCadence2', baseUrl).href;
    retryScript.async = true;
    retryScript.onload = () => {
      wildernessMapFallbackState.retryFinished = true;
      const recovered = window.WildernessMap; // Used to distinguish the real module installed by the retry from the temporary fallback namespace.
      if (!recovered || recovered === fallback || typeof recovered.init !== 'function') {
        window.WildernessMap = fallback;
        reportWildernessMapLoadIssue('Retry loaded but did not install window.WildernessMap; fog-of-war and map waypoints remain disabled for this session.', 'error');
        return;
      }
      if (wildernessMapFallbackState.deps) {
        try {
          recovered.init(wildernessMapFallbackState.deps);
        } catch (error) {
          window.WildernessMap = fallback;
          reportWildernessMapLoadIssue(`Retry installed WildernessMap but init failed: ${error?.message || error}`, 'error');
          return;
        }
      }
      reportWildernessMapLoadIssue('Recovered wilderness-map.js after the parser-time module was unavailable.');
    };
    retryScript.onerror = () => {
      wildernessMapFallbackState.retryFinished = true;
      reportWildernessMapLoadIssue('wilderness-map.js was unavailable at boot and the cache-busted retry also failed; continuing without fog-of-war/map waypoints instead of stopping gameplay.', 'error');
    };
    document.head.appendChild(retryScript);
  }

  function installWildernessMapFallback() {
    if (window.WildernessMap) return false;
    let fallback = null; // Used by every fallback method to request the same one-shot module recovery without capturing a not-yet-assigned object.
    fallback = {
      __loadFallback: true,
      init(injectedDeps) {
        wildernessMapFallbackState.deps = injectedDeps || wildernessMapFallbackState.deps;
        reportWildernessMapLoadIssue('Required wilderness-map.js namespace was missing before game initialization; retrying the module instead of allowing the render loop to crash.', 'error');
        retryWildernessMapModule(fallback);
      },
      updateFogAroundPlayer() { retryWildernessMapModule(fallback); },
      renderMapPanel() { retryWildernessMapModule(fallback); },
      setWaypoint() { retryWildernessMapModule(fallback); },
      clearWaypoint() {},
      clearWaypointForThreat() {},
      rememberDiscoveredThreat() {},
      forgetDiscoveredThreat() {},
      reconcileDiscoveredCamps() {},
      getDiscoveredThreats: () => ({}),
      getCompassWaypoint: () => null,
      getDebug: () => ({
        unavailable: true,
        retryStarted: wildernessMapFallbackState.retryStarted,
        retryFinished: wildernessMapFallbackState.retryFinished,
      }),
    };
    window.WildernessMap = fallback;
    retryWildernessMapModule(fallback);
    return true;
  }

  installWildernessMapFallback();

  const HALF_VIEW_RAD = Math.PI * 0.62; // Used to map a wide 223-degree bearing window across the compass strip.
  const UPDATE_INTERVAL_MS = 33; // Used to keep bearing motion smooth while avoiding redundant work above 30 Hz.
  const CARDINALS = Object.freeze([
    { id: 'east', label: 'E', angle: 0 },
    { id: 'south', label: 'S', angle: Math.PI / 2 },
    { id: 'west', label: 'W', angle: Math.PI },
    { id: 'north', label: 'N', angle: -Math.PI / 2 },
  ]);
  let lastUpdateAt = 0; // Used to throttle the module's lightweight requestAnimationFrame bridge.
  let lastDebug = { visible: false, areaId: '', headingDeg: 0, headingSource: 'none', markers: [], offAreaQuestTargets: 0, offAreaWaypoint: null }; // Used by mobile Pixel Probe reports.

  function angleDiff(target, source) {
    let delta = target - source;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    return delta;
  }

  function normalizeAngle(angle) {
    let value = Number(angle) || 0; // Used by camera-azimuth conversion so equivalent headings share the same stable -PI..PI range.
    while (value > Math.PI) value -= Math.PI * 2;
    while (value <= -Math.PI) value += Math.PI * 2;
    return value;
  }

  function markerSize(distanceTiles) {
    const distance = Math.max(0, Number(distanceTiles) || 0); // Used to make nearby symbols conspicuously larger than distant ones.
    return Math.max(9, Math.min(25, 25 - Math.log2(distance + 1) * 3.35));
  }

  function currentDeps() {
    return window.Combat?.deps || null;
  }

  function headingFromDirection(direction) {
    const x = Number(direction?.x); // Used with z below to project a camera/aim ray onto the game's horizontal X/Z plane.
    const z = Number(direction?.z); // Used with x above so pitch never changes the compass heading.
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.hypot(x, z) < 1e-6) return null;
    return Math.atan2(z, x);
  }

  function headingFromCameraAzimuthDeg(azimuthDeg) {
    const value = Number(azimuthDeg); // activeCameraAzimuth is the target-to-camera THREE.js Y rotation; the compass needs the opposite camera-look direction.
    if (!Number.isFinite(value)) return null;
    const azimuthRad = value * Math.PI / 180;
    return normalizeAngle(-azimuthRad - Math.PI / 2); // azimuth 0 = camera south looking north, so compass heading is -PI/2.
  }

  function currentHeading(deps, player) {
    const cameraAzimuthHeading = headingFromCameraAzimuthDeg(window.__hobunjiFurnitureDebug?.activeCameraAzimuthDeg); // True rendered camera orbit; unlike the gameplay aim ray, this changes on the farm even while the character stays fixed.
    if (cameraAzimuthHeading != null) return { heading: cameraAzimuthHeading, source: 'camera-azimuth' };
    try {
      const ray = deps?.getPlayerAimRay?.(); // Secondary fallback for boot paths where the camera debug bridge has not published its azimuth yet.
      const heading = headingFromDirection(ray?.direction);
      if (heading != null) return { heading, source: 'camera-ray' };
    } catch (_) {
      // Camera-ray creation can be unavailable during scene transitions; the player fallback below keeps the HUD stable until the next frame.
    }
    const playerHeading = Number(player?.angle); // Defensive boot/transition fallback only; normal gameplay should resolve the camera azimuth above.
    return { heading: Number.isFinite(playerHeading) ? playerHeading : 0, source: 'player-fallback' };
  }

  const DEDUPE_DISTANCE = .75; // Existing strict suppression radius, in tiles.
  let lastDedupe = { targets: 0, comparisons: 0, strategy: 'none' }; // On-demand mobile diagnostics.
  function dedupeTargets(targets) {
    let comparisons=0; // Exact distance checks rather than bucket probes.
    const linear=()=>{
      const result=[];
      for(let i=0;i<targets.length;i++){
        const target=targets[i];let suppressed=false;
        // Only the original prefix can suppress a marker; never scan its suffix.
        for(let j=0;j<i;j++){
          const other=targets[j];if(!(other.priority<target.priority))continue;
          comparisons++;
          if(Math.hypot(other.col-target.col,other.row-target.row)<DEDUPE_DISTANCE){suppressed=true;break;}
        }
        if(!suppressed)result.push(target);
      }
      lastDedupe={targets:targets.length,comparisons,strategy:'linear'};
      return result;
    };
    if(targets.length<32)return linear(); // Avoid grid allocations below the measured sparse crossover.
    const firstPriority=targets[0].priority; // Identical priority cannot suppress any other marker.
    if(targets.every(target=>target.priority===firstPriority)){
      lastDedupe={targets:targets.length,comparisons:0,strategy:'same-priority'};
      return targets.slice();
    }
    const columns=new Map(); // One-tile cells: pairs less than .75 apart occupy neighboring cells.
    const kept=[]; // Preserve original source/insertion order.
    for(const target of targets){
      const col=Number(target.col),row=Number(target.row);
      if(!Number.isFinite(col)||!Number.isFinite(row)){kept.push(target);continue;}
      const cx=Math.floor(col),cy=Math.floor(row);
      if(!Number.isSafeInteger(cx-1)||!Number.isSafeInteger(cx+1)||!Number.isSafeInteger(cy-1)||!Number.isSafeInteger(cy+1)){
        comparisons=0;return linear(); // Extreme coordinates cannot certify neighboring cells.
      }
      let suppressed=false;
      for(let x=cx-1;x<=cx+1&&!suppressed;x++){
        const rows=columns.get(x);
        if(!rows)continue;
        for(let y=cy-1;y<=cy+1&&!suppressed;y++){
          const priorities=rows.get(y);
          if(!priorities)continue;
          for(const [priority,entries] of priorities){
            if(!(priority<target.priority))continue;
            for(const other of entries){
              comparisons++;
              if(Math.hypot(other.col-target.col,other.row-target.row)<DEDUPE_DISTANCE){suppressed=true;break;}
            }
            if(suppressed)break;
          }
        }
      }
      if(!suppressed)kept.push(target);
      // The original full-prefix rule includes even suppressed markers as suppressors.
      let rows=columns.get(cx);
      if(!rows){rows=new Map();columns.set(cx,rows);}
      let priorities=rows.get(cy);
      if(!priorities){priorities=new Map();rows.set(cy,priorities);}
      let entries=priorities.get(target.priority);
      if(!entries){entries=[];priorities.set(target.priority,entries);}
      entries.push(target);
    }
    lastDedupe={targets:targets.length,comparisons,strategy:'grid'};
    return kept;
  }

  function collectTargets(areaId) {
    const targets = [];
    let offAreaQuestTargets = 0; // Used to tell mobile diagnostics why an active quest has no current bearing marker.
    let offAreaWaypoint = null; // Used to explain why a saved waypoint is absent until its wilderness region is entered.
    const waypoint = window.WildernessMap?.getCompassWaypoint?.();
    if (waypoint) {
      if (waypoint.zoneId === areaId) {
        // Insert first with the strongest priority so a waypoint chosen on a
        // camp/den marker replaces the automatic marker at the same position
        // instead of drawing two symbols on top of each other.
        targets.push({
          id: `waypoint:${waypoint.id}`, source: 'waypoint', label: waypoint.label,
          col: waypoint.col, row: waypoint.row, symbol: '⬙', color: '#58d8ff', priority: -1,
        });
      } else {
        offAreaWaypoint = { id: waypoint.id, label: waypoint.label, zoneId: waypoint.zoneId };
      }
    }
    // One combined read per frame — see ProceduralTasks.allCompassTargets,
    // which caches the expensive quest-history scan and only re-resolves
    // live NPC positions here.
    const questTargets = window.ProceduralTasks?.allCompassTargets?.() || { active: [], pending: [] };
    for (const target of questTargets.active) {
      if (target.areaId !== areaId) { offAreaQuestTargets++; continue; }
      targets.push({ ...target, source: 'quest', symbol: '◆', color: '#f9e28a', priority: 0 });
    }
    // A quest-giver who hasn't been asked yet (or is mid-ask) gets a purple
    // '!' instead of the gold diamond — same visual language an Elder
    // Scrolls-style compass uses to flag "this person wants to talk to you"
    // before you've ever opened their dialogue.
    for (const target of questTargets.pending) {
      if (target.areaId !== areaId) { offAreaQuestTargets++; continue; }
      targets.push({ ...target, source: 'pending-request', symbol: '!', color: '#c9a0ff', priority: 0 });
    }
    for (const [id, marker] of window.BountyBoard?.markers || []) {
      if (marker.zoneId !== areaId) continue;
      targets.push({ id: `bounty:${id}`, source: 'bounty', label: `Bounty: ${marker.label}`, col: marker.col, row: marker.row, symbol: '☠', color: '#f3c64f', priority: 1 });
    }
    // Slagothim trade caravans inside their compass radius (js/slagothim-traders.js).
    for (const target of window.SlagothimTraders?.compassTargets?.(areaId) || []) targets.push(target);
    for (const [id, marker] of window.BanditCamps?.perceivedThreats || []) {
      if (marker.zoneId !== areaId) continue;
      targets.push({
        id: `threat:${id}`, source: marker.kind, label: marker.label,
        col: marker.col, row: marker.row,
        symbol: marker.kind === 'den' ? '▲' : '⚔',
        color: marker.kind === 'den' ? '#d7c59a' : '#ef6657', priority: 2,
      });
    }
    const deduped = dedupeTargets(targets);
    return { targets: deduped, offAreaQuestTargets, offAreaWaypoint };
  }

  // Indicator spans are reused across updates instead of replaceChildren() +
  // createElement at 30 Hz: every rebuild queued childList mutations for each
  // body-wide MutationObserver (15+ of them) even while the player stood still.
  // Each property is compared before writing so an unchanged strip writes nothing.
  function setIfChanged(target, key, value) {
    if (target[key] !== value) target[key] = value;
  }

  function setStyleProperty(element, name, value) {
    if (element.style.getPropertyValue(name) !== value) {
      if (value) element.style.setProperty(name, value);
      else element.style.removeProperty(name);
    }
  }

  function indicatorAt(layer, index) {
    const existing = layer.children[index];
    if (existing) return existing;
    const element = document.createElement('span'); // Used as one reusable cardinal or target indicator in the strip.
    layer.appendChild(element);
    return element;
  }

  function renderIndicators(layer, entries, heading, playerCol, playerRow) {
    const debugMarkers = [];
    let used = 0;
    for (const entry of entries) {
      const targetAngle = entry.angle ?? Math.atan2(entry.row - playerRow, entry.col - playerCol);
      const delta = angleDiff(targetAngle, heading);
      if (Math.abs(delta) > HALF_VIEW_RAD) continue;
      const leftPercent = 50 + delta / HALF_VIEW_RAD * 50;
      const edgeOpacity = Math.max(0.2, 1 - Math.pow(Math.abs(delta) / HALF_VIEW_RAD, 3));
      const distance = entry.angle == null ? Math.hypot(entry.col - playerCol, entry.row - playerRow) : null;
      const indicator = indicatorAt(layer, used++);
      setIfChanged(indicator, 'className', entry.angle == null ? 'nav-compass-marker' : 'nav-compass-cardinal');
      setIfChanged(indicator, 'textContent', entry.symbol || entry.label);
      setStyleProperty(indicator, 'left', `${leftPercent}%`);
      setStyleProperty(indicator, 'opacity', String(edgeOpacity));
      if (distance != null) {
        const size = markerSize(distance);
        const title = `${entry.label} — ${distance.toFixed(distance < 10 ? 1 : 0)} tiles`;
        setStyleProperty(indicator, '--nav-marker-size', `${size.toFixed(1)}px`);
        setStyleProperty(indicator, 'color', entry.color || '');
        setIfChanged(indicator, 'title', title);
        if (indicator.getAttribute('aria-label') !== title) indicator.setAttribute('aria-label', title);
        debugMarkers.push({ id: entry.id, source: entry.source, label: entry.label, distanceTiles: Number(distance.toFixed(1)), sizePx: Number(size.toFixed(1)), bearingDeg: Number((delta * 180 / Math.PI).toFixed(1)) });
      } else {
        setStyleProperty(indicator, '--nav-marker-size', '');
        setStyleProperty(indicator, 'color', '');
        setIfChanged(indicator, 'title', '');
        if (indicator.hasAttribute('aria-label')) indicator.removeAttribute('aria-label');
      }
    }
    while (layer.children.length > used) layer.lastElementChild.remove();
    return debugMarkers;
  }

  function update(now = performance.now()) {
    if (now - lastUpdateAt < UPDATE_INTERVAL_MS) return;
    lastUpdateAt = now;
    const root = document.getElementById('navigationCompass');
    const layer = document.getElementById('navigationCompassLayer');
    const deps = currentDeps();
    const areaId = deps?.getCurrentArea?.() || '';
    const player = deps?.player;
    const hidden = !root || !layer || !player || document.getElementById('menuPanel')?.classList.contains('open');
    if (root) root.classList.toggle('show', !hidden);
    if (hidden) {
      lastDebug = { ...lastDebug, visible: false, areaId };
      return;
    }
    const { heading, source: headingSource } = currentHeading(deps, player); // True camera-orbit heading; independent from character/body rotation on the farm and in Character View.
    const playerCol = player.x / deps.TILE;
    const playerRow = player.y / deps.TILE;
    const { targets, offAreaQuestTargets, offAreaWaypoint } = collectTargets(areaId);
    const entries = [...CARDINALS.map(cardinal => ({ ...cardinal, symbol: cardinal.label })), ...targets];
    const markers = renderIndicators(layer, entries, heading, playerCol, playerRow);
    lastDebug = { visible: true, areaId, headingDeg: Number((heading * 180 / Math.PI).toFixed(1)), headingSource, markers, offAreaQuestTargets, offAreaWaypoint };
  }

  const SCHEDULER_ID = 'navigation-compass'; // Stable scheduler identity for RuntimeFrameScheduler ownership, disposal, and diagnostics.

  function scheduledFrame({ timestamp }) {
    update(timestamp);
  }

  window.RuntimeFrameScheduler.register(SCHEDULER_ID, scheduledFrame, {
    phase: 'post-game',
    owner: 'NavigationCompass',
    description: 'Updates compass heading and visible navigation markers.',
  });
  window.NavigationCompass = Object.freeze({
    update,
    getDebug: () => ({ ...lastDebug, dedupe:{...lastDedupe}, markers: lastDebug.markers.map(marker => ({ ...marker })) }),
    _test: Object.freeze({ angleDiff, normalizeAngle, markerSize, headingFromDirection, headingFromCameraAzimuthDeg, currentHeading, collectTargets, dedupeTargets, renderIndicators }),
  });
})();