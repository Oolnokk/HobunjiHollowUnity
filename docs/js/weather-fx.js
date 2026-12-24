(() => {
  'use strict';
  const THREE = window.THREE;

  // Weather rolling (daily forecast + rain-window scheduling), the outdoor
  // day/night + weather lighting overlay (sky tint, lantern masks, lightning
  // flash), and the trench-flow water particle / paddy ripple FX. Extracted
  // out of game.js following the same window.<Namespace> + init(deps)
  // pattern as its sibling systems.
  //
  // lightningAlpha and sceneTransAlpha stay in game.js on purpose — both
  // are read by drawOverlays()/the scene-transition system, code well
  // outside this module's scope — and come in through deps (lightningAlpha
  // as a getter/setter pair, since updateLightningFlash both reads and
  // writes it; sceneTransAlpha as a getter only). _flowingTrenchTiles/
  // _townFlowingTrenchTiles likewise stay behind — reassigned wholesale by
  // the terrain-tick code — threaded as getters. grid/camX/camY are `let`s
  // reassigned elsewhere in game.js too, so they're getters as well, even
  // though a scan found camX/camY are never actually reassigned in
  // practice (rain-ripple placement always centers on the initial farm
  // camera position — likely stale/vestigial pre-existing behavior,
  // preserved as-is rather than "fixed" here).
  let deps = null;
  const _presentationBufferSize = new THREE.Vector2(); // Reused by render-surface checks so the lighting loop never allocates a Vector2 just to inspect framebuffer size.
  let _presentationRepairCount = 0; // Count of WebGL/overlay size repairs, surfaced through Pixel Probe for no-console diagnosis.
  let _contextLossCount = 0; // Count of browser-reported WebGL context losses on the gameplay canvas.
  let _contextRestoreCount = 0; // Count of browser-reported WebGL context restorations on the gameplay canvas.
  let _boundRendererCanvas = null; // Gameplay canvas currently carrying the context loss/restore listeners.
  let _contextRepairQueued = false; // Prevents duplicate restore repairs when a browser emits clustered restoration notifications.
  let _dispatchingRepairResize = false; // Guards the one synthetic resize used to let game.js resize its private postprocess targets too.
  let _lastPresentationRepair = null; // Last repair reason/dimensions copied into Pixel Probe diagnostics.
  let _lastContextEvent = 'none'; // Last context event copied into Pixel Probe diagnostics.
  let _sourceTextureRebuilds = 0; // Number of authored surface canvases rebuilt after WebGL restoration, reported by Pixel Probe.
  let _sourceTextureFailures = 0; // Number of source reloads that could not provide an opaque replacement.
  const PRESENTATION_TEXTURE_SLOTS = Object.freeze(['map', 'alphaMap', 'aoMap', 'lightMap', 'emissiveMap', 'bumpMap', 'normalMap', 'displacementMap', 'roughnessMap', 'metalnessMap']); // Material texture slots re-uploaded only for the active scene after a context restore.

  function _presentationRect() {
    const rect = deps?.getThreeRect?.();
    const width = Number(rect?.width);
    const height = Number(rect?.height);
    if (!(width > 1) || !(height > 1)) return null;
    return { width: Math.max(2, Math.round(width)), height: Math.max(2, Math.round(height)) };
  }

  function _overlayPixelRatio() {
    return Math.min(Math.max(Number(window.devicePixelRatio) || 1, 0.1), 2);
  }

  function _resizePresentationCanvas(canvas, context, width, height, pixelRatio) {
    if (!canvas) return false;
    const targetWidth = Math.max(1, Math.round(width * pixelRatio));
    const targetHeight = Math.max(1, Math.round(height * pixelRatio));
    if (canvas.width === targetWidth && canvas.height === targetHeight) return false;
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    context?.setTransform?.(pixelRatio, 0, 0, pixelRatio, 0, 0);
    return true;
  }

  function _refreshActiveSceneGpuResources() {
    const scene = window.GridTileAccessors?.getActiveScene?.() || deps?.getActiveScene?.() || null;
    if (!scene?.traverse) return { materials: 0, textures: 0 };
    const materials = new Set();
    const textures = new Set();
    scene.traverse(object => {
      const list = Array.isArray(object?.material) ? object.material : [object?.material];
      for (const material of list) {
        if (!material) continue;
        materials.add(material);
        for (const slot of PRESENTATION_TEXTURE_SLOTS) {
          const texture = material[slot];
          if (texture?.isTexture) textures.add(texture);
        }
      }
    });
    for (const texture of textures) {
      texture.needsUpdate = true;
      if (texture.userData?.naturalSurfaceBodySpriteTint && texture.userData.hobunjiAuthoredSurfacePath) {
        _rebuildAuthoredSurfaceTexture(texture);
      }
    }
    for (const material of materials) material.needsUpdate = true;
    return { materials: materials.size, textures: textures.size };
  }

  function _hasOpaquePixels(image) {
    try {
      const canvas = document.createElement('canvas'); // Temporary readback used only during context recovery to reject a transparent cached canvas.
      canvas.width = canvas.height = 8;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, 8, 8);
      const pixels = context.getImageData(0, 0, 8, 8).data;
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 8) return true;
    } catch (_) { return false; }
    return false;
  }

  function _rebuildAuthoredSurfaceTexture(texture) {
    const path = texture.userData.hobunjiAuthoredSurfacePath; // Original PNG loaded again to replace a canvas whose backing pixels were lost during the GPU reset.
    const tint = texture.userData.naturalSurfaceBodySpriteTintTarget; // Preserves the surface's existing body-style tint.
    const image = new Image(); // Fresh decoded source prevents reusing the existing potentially blank canvas.
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      if (!_hasOpaquePixels(image)) { _sourceTextureFailures++; return; }
      let replacement = image; // Opaque source is the safe fallback if the tint path returns a blank cached canvas.
      const tintCanvas = window.HobunjiSpritePngSurface?.tintSurfaceCanvas;
      if (typeof tintCanvas === 'function' && tint) {
        try {
          const result = tintCanvas(image, `${path}|${tint}|restore-${_contextRestoreCount}`, { hex: tint }, '', 'A');
          if (result && _hasOpaquePixels(result)) replacement = result;
        } catch (_) { /* Preserve the opaque authored PNG when recoloring fails. */ }
      }
      texture.image = replacement;
      texture.userData.hobunjiAuthoredSurfaceState = replacement === image ? 'authored-png-raw-restored' : 'authored-png-tinted-restored';
      texture.needsUpdate = true;
      _sourceTextureRebuilds++;
    };
    image.onerror = () => { _sourceTextureFailures++; };
    image.src = path;
  }

  function _dispatchPresentationResize() {
    if (_dispatchingRepairResize) return false;
    _dispatchingRepairResize = true;
    try {
      window.dispatchEvent?.(new Event('resize'));
      return true;
    } catch (_) {
      return false;
    } finally {
      _dispatchingRepairResize = false;
    }
  }

  let _deviceLost = false; // WebGPURenderer: true from a device loss until it is rebuilt.
  let _deviceFailed = false; // WebGPURenderer gave up rebuilding (status 'failed').
  function _queueSurfaceRepair() {
    if (_contextRepairQueued) return;
    _contextRepairQueued = true;
    const run = () => {
      _contextRepairQueued = false;
      ensurePresentationSurface({
        forceRenderer: true,
        refreshScene: true,
        dispatchResize: true,
        reason: 'context-restored',
      });
    };
    setTimeout(run, 0); // One-shot post-restore defer; no animation-frame ownership is needed for this recovery task.
  }

  function _bindRendererContextRecovery(renderer = window.__hobunjiGameRenderer) {
    const canvas = renderer?.domElement;
    if (!canvas?.addEventListener || canvas === _boundRendererCanvas) return;
    _boundRendererCanvas = canvas;
    if (renderer.isWebGPURenderer && renderer.hobunjiDeviceListeners) {
      // WebGPURenderer rebuilds itself after a device loss (WebGPU) or once
      // the browser restores its WebGL2 context (fallback backend); see
      // scripts/three-vendor/entry-webgpu.js. Its events replace the canvas
      // events here, so a fallback-backend loss is not counted twice.
      renderer.hobunjiDeviceListeners.add(event => {
        const at = Math.round(performance.now());
        if (event.type === 'lost') {
          _contextLossCount++;
          _deviceLost = true;
          _lastContextEvent = `device-lost@${at}ms${event.info?.reason ? ` (${event.info.reason})` : ''}`;
        } else if (event.type === 'restored') {
          _contextRestoreCount++;
          _deviceLost = false;
          _lastContextEvent = `device-restored@${at}ms (attempt ${event.attempt})`;
          _queueSurfaceRepair();
        } else if (event.type === 'failed') {
          _deviceFailed = true;
          _lastContextEvent = `device-restore-failed@${at}ms`;
          const message = 'Graphics device lost and could not be restored. Reload the page to keep playing.';
          window.__farmLog?.(message, 'error');
          try { window.ToastNotifications?.showToast?.(message, false); } catch (_) {}
        }
      });
      return;
    }
    canvas.addEventListener('webglcontextlost', event => {
      _contextLossCount++;
      _lastContextEvent = `lost@${Math.round(performance.now())}ms`;
      // Three.js also prevents the default internally. Repeating it here makes
      // restoration explicit even if a renderer wrapper changes listener order.
      event.preventDefault?.();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      _contextRestoreCount++;
      _lastContextEvent = `restored@${Math.round(performance.now())}ms`;
      _queueSurfaceRepair();
    });
  }

  function ensurePresentationSurface({
    forceRenderer = false,
    refreshScene = false,
    dispatchResize = false,
    reason = 'lighting-draw',
  } = {}) {
    let rect = _presentationRect();
    if (!rect) return null;

    const renderer = window.__hobunjiGameRenderer || null;
    _bindRendererContextRecovery(renderer);

    const lightingCanvas = deps?.lctx?.canvas || document.getElementById('lightingCanvas');
    const overlayCanvas = document.getElementById('overlayCanvas');
    const overlayContext = overlayCanvas?.getContext?.('2d') || null;
    const overlayPixelRatio = _overlayPixelRatio();

    const measure = () => {
      let actualWidth = 0;
      let actualHeight = 0;
      let expectedWidth = 0;
      let expectedHeight = 0;
      let rendererBufferWidth = 0;
      let rendererBufferHeight = 0;
      if (renderer) {
        const pixelRatio = Math.max(0.1, Number(renderer.getPixelRatio?.()) || 1);
        const canvas = renderer.domElement; // Actual WebGL backing store; unlike getDrawingBufferSize(), this catches canvas-vs-renderer state drift after a context reset.
        actualWidth = Math.round(Number(canvas?.width) || 0);
        actualHeight = Math.round(Number(canvas?.height) || 0);
        expectedWidth = Math.max(1, Math.round(rect.width * pixelRatio));
        expectedHeight = Math.max(1, Math.round(rect.height * pixelRatio));
        if (renderer.getDrawingBufferSize) {
          renderer.getDrawingBufferSize(_presentationBufferSize);
          rendererBufferWidth = Math.round(Number(_presentationBufferSize.x) || 0);
          rendererBufferHeight = Math.round(Number(_presentationBufferSize.y) || 0);
        }
      }
      const expectedOverlayWidth = Math.max(1, Math.round(rect.width * overlayPixelRatio));
      const expectedOverlayHeight = Math.max(1, Math.round(rect.height * overlayPixelRatio));
      return {
        actualWidth,
        actualHeight,
        expectedWidth,
        expectedHeight,
        expectedOverlayWidth,
        expectedOverlayHeight,
        rendererMismatch: !!renderer && (
          Math.abs(actualWidth - expectedWidth) > 1
          || Math.abs(actualHeight - expectedHeight) > 1
          || (rendererBufferWidth > 0 && Math.abs(rendererBufferWidth - expectedWidth) > 1)
          || (rendererBufferHeight > 0 && Math.abs(rendererBufferHeight - expectedHeight) > 1)
        ),
        rendererBufferWidth,
        rendererBufferHeight,
        lightingMismatch: !!lightingCanvas && (
          lightingCanvas.width !== expectedOverlayWidth
          || lightingCanvas.height !== expectedOverlayHeight
        ),
        overlayMismatch: !!overlayCanvas && (
          overlayCanvas.width !== expectedOverlayWidth
          || overlayCanvas.height !== expectedOverlayHeight
        ),
      };
    };

    let measured = measure();
    const mismatchBeforeRepair = measured.rendererMismatch || measured.lightingMismatch || measured.overlayMismatch;
    let resizeDispatched = false;

    // game.js is the authoritative resize owner: it updates the gameplay
    // renderer, private outline render targets, both 2D canvases, and their DPR
    // transforms together. Reuse that complete path first whenever any surface
    // has drifted, instead of independently "fixing" only the visible canvas.
    if (dispatchResize || forceRenderer || mismatchBeforeRepair) {
      resizeDispatched = _dispatchPresentationResize();
      rect = _presentationRect() || rect;
      measured = measure();
    }

    let rendererResized = false;
    if (renderer?.setSize && (forceRenderer || measured.rendererMismatch)) {
      renderer.setRenderTarget?.(null);
      renderer.setSize(rect.width, rect.height);
      if (deps?.camera?.isCamera) {
        deps.camera.aspect = rect.width / rect.height;
        deps.camera.updateProjectionMatrix?.();
      }
      rendererResized = true;
      measured = measure();
    }

    const lightingResized = measured.lightingMismatch
      ? _resizePresentationCanvas(lightingCanvas, deps?.lctx, rect.width, rect.height, overlayPixelRatio)
      : false;
    const overlayResized = measured.overlayMismatch
      ? _resizePresentationCanvas(overlayCanvas, overlayContext, rect.width, rect.height, overlayPixelRatio)
      : false;

    if (forceRenderer) renderer?.state?.reset?.();
    const refreshed = refreshScene ? _refreshActiveSceneGpuResources() : { materials: 0, textures: 0 };
    if (resizeDispatched || rendererResized || lightingResized || overlayResized || refreshScene) {
      const finalCanvas = renderer?.domElement;
      const finalFramebuffer = finalCanvas
        ? `${Math.round(Number(finalCanvas.width) || 0)}x${Math.round(Number(finalCanvas.height) || 0)}`
        : 'unknown';
      let finalRendererBuffer = 'unknown';
      if (renderer?.getDrawingBufferSize) {
        renderer.getDrawingBufferSize(_presentationBufferSize);
        finalRendererBuffer = `${Math.round(_presentationBufferSize.x)}x${Math.round(_presentationBufferSize.y)}`;
      }
      _presentationRepairCount++;
      _lastPresentationRepair = {
        reason,
        css: `${rect.width}x${rect.height}`,
        framebuffer: finalFramebuffer,
        rendererBuffer: finalRendererBuffer,
        expectedFramebuffer: measured.expectedWidth && measured.expectedHeight ? `${measured.expectedWidth}x${measured.expectedHeight}` : 'unknown',
        lightingCanvas: lightingCanvas ? `${lightingCanvas.width}x${lightingCanvas.height}` : 'missing',
        overlayCanvas: overlayCanvas ? `${overlayCanvas.width}x${overlayCanvas.height}` : 'missing',
        refreshedMaterials: refreshed.materials,
        refreshedTextures: refreshed.textures,
      };
    }

    return { rect, rendererResized, lightingResized, overlayResized };
  }

  function getRenderRecoveryState() {
    const rect = _presentationRect();
    const renderer = window.__hobunjiGameRenderer || null;
    let framebuffer = 'unknown';
    let rendererBuffer = 'unknown';
    let expectedFramebuffer = 'unknown';
    let contextLost = false;
    if (renderer) {
      const pixelRatio = Math.max(0.1, Number(renderer.getPixelRatio?.()) || 1);
      const canvas = renderer.domElement; // Report the actual WebGL canvas backing dimensions separately from Three.js's cached drawing-buffer dimensions.
      if (canvas) framebuffer = `${Math.round(Number(canvas.width) || 0)}x${Math.round(Number(canvas.height) || 0)}`;
      if (renderer.getDrawingBufferSize) {
        renderer.getDrawingBufferSize(_presentationBufferSize);
        rendererBuffer = `${Math.round(_presentationBufferSize.x)}x${Math.round(_presentationBufferSize.y)}`;
      }
      if (rect) expectedFramebuffer = `${Math.round(rect.width * pixelRatio)}x${Math.round(rect.height * pixelRatio)}`;
      try { contextLost = _deviceLost || !!renderer.getContext?.()?.isContextLost?.(); } catch (_) {}
    }
    const overlayPixelRatio = _overlayPixelRatio();
    const expectedOverlay = rect ? `${Math.round(rect.width * overlayPixelRatio)}x${Math.round(rect.height * overlayPixelRatio)}` : 'unknown';
    const lightingCanvas = deps?.lctx?.canvas || document.getElementById('lightingCanvas');
    const overlayCanvas = document.getElementById('overlayCanvas');
    return {
      contextLosses: _contextLossCount,
      contextRestores: _contextRestoreCount,
      sourceTextureRebuilds: _sourceTextureRebuilds,
      sourceTextureFailures: _sourceTextureFailures,
      contextLost,
      deviceStatus: renderer?.hobunjiDeviceState?.status || null,
      deviceRestoreFailed: _deviceFailed,
      repairs: _presentationRepairCount,
      css: rect ? `${rect.width}x${rect.height}` : 'unknown',
      framebuffer,
      rendererBuffer,
      expectedFramebuffer,
      expectedOverlay,
      lightingCanvas: lightingCanvas ? `${lightingCanvas.width}x${lightingCanvas.height}` : 'missing',
      overlayCanvas: overlayCanvas ? `${overlayCanvas.width}x${overlayCanvas.height}` : 'missing',
      lastContextEvent: _lastContextEvent,
      lastRepair: _lastPresentationRepair,
    };
  }

  const THUNDER_SFX = Object.freeze({
    url: 'assets/audio/sfx/sfx_thunder1.mp3',
    volume: 0.9,
  }); // Existing finished weather one-shot; played once per lightning sequence.
  let thunderPreload = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    sleetForecastDay = null; // Reinitialize cached weather when a preview/world supplies new dependencies.
    sleetDebugAnchor = null;
    _bindRendererContextRecovery();
    ensurePresentationSurface({ reason: 'weather-init' });
    // Warm the real thunder recording once so a strike does not have to begin
    // its first network/decode work at the exact frame the flash starts.
    if (typeof Audio === 'function') {
      thunderPreload = new Audio(THUNDER_SFX.url);
      thunderPreload.preload = 'auto';
      try { thunderPreload.load?.(); } catch (_) {}
    }
  }
  function playThunderSfx() {
    // Thunder shares the same building attenuation/low-pass settings as the
    // rain and wind layers, while still honoring the global object-SFX mixer.
    const area = deps?.getCurrentArea?.() || ''; // Identifies the player's active scene at the moment lightning strikes.
    const acoustics = window.Music?.weatherAcousticsForArea?.(area); // Shares indoor settings with the loop mixer instead of inventing a second weather profile.
    const indoors = acoustics?.indoors ?? (area === 'interior' || !!deps?._isBuildingArea?.(area));
    const volumeScale = indoors ? (acoustics?.volume ?? 0.32) : 1; // Keeps thunder audible, but outside the walls.
    const sfx = indoors ? { ...THUNDER_SFX, lowpassHz: acoustics?.cutoffHz ?? 780 } : THUNDER_SFX; // Only indoor thunder needs the Web Audio filter.
    if (window.AudioSystem?.playObjectSfx) {
      window.AudioSystem.playObjectSfx(sfx, volumeScale);
      return;
    }
    if (typeof Audio !== 'function') return;
    const snd = thunderPreload?.cloneNode?.(true) || new Audio(THUNDER_SFX.url);
    snd.volume = THUNDER_SFX.volume * volumeScale; // Volume-only fallback still sounds distant without the shared SFX player.
    try { snd.play?.()?.catch?.(() => {}); } catch (_) {}
  }
  let debugWeatherOverride = null; // Read by updateRainState while Testing Arena weather buttons are active.

  const STORM_NAMES = [
    'Squall Ashgrave', 'Tempest Hollowbell', 'Gale Duskmire', 'Storm Fenwrack',
    'Tempest Rimewind', 'Squall Cindermoor', 'Gale Thornhollow', 'Storm Marrowdeep',
    'Tempest Sootveil', 'Gale Bramblegust', 'Squall Wraithrain', 'Storm Emberfall',
  ];
  let lastStormDay = 0;
  function checkForMajorStorm() {
    const calendar = deps.calendar;
    if (calendar.weather !== 'storm') return;
    if (calendar.day === lastStormDay) return;
    // ~30% of storm days trigger a major event
    const roll = deps.seededRandom(calendar.day * 6173 + 41);
    if (roll > 0.30) return;
    lastStormDay = calendar.day;

    const grid = deps.getGrid();
    let trenchesHit = 0, raisedHit = 0;
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    for (let row = 0; row < rows; row++) {
      for (let col = minCol; col < cols; col++) {
        const tile = grid[row]?.[col];
        if (!tile) continue;
        const hitRoll = deps.seededRandom(col * 17 + row * 31 + calendar.day * 7);
        if (tile.type === deps.TileType.TRENCH && hitRoll < 0.22) {
          tile.type = deps.TileType.GRASS; tile.water = 0.6; tile.flow = false;
          trenchesHit++;
        } else if (tile.type === deps.TileType.RAISED && hitRoll < 0.18) {
          tile.type = deps.TileType.TILLED; tile.water = deps.clamp(tile.water + 0.3, 0, 1);
          raisedHit++;
        }
      }
    }

    const name = STORM_NAMES[calendar.day % STORM_NAMES.length];
    const dmgText = [
      trenchesHit > 0 ? `${trenchesHit} trench${trenchesHit > 1 ? 'es' : ''} collapsed` : null,
      raisedHit   > 0 ? `${raisedHit} raised bed${raisedHit > 1 ? 's' : ''} flattened` : null,
    ].filter(Boolean).join(', ');
    deps.showToast(`⚡ ${name}! ${dmgText || 'No structural damage.'}`, false);
    deps.debugLog(`major storm: ${name} — ${dmgText || 'no damage'}`);
  }

  // ── Lantern light masks ────────────────────────────────────────────
  // Carried by the player and any NPC tagged "watch" (the Watch). Punches
  // a soft hole through the day/night darkness tint: a short inner ring
  // where the tint is almost fully cleared (actual clarity), surrounded by
  // a much larger, dim halo (the lantern "shines" further than it actually
  // reveals detail).
  const LANTERN_CLARITY_TILES = 1.3; // fully-cleared radius, in tiles
  const LANTERN_SHINE_TILES   = 5.0; // total falloff radius, in tiles

  // Measures a world-space distance in screen pixels, but along the
  // CAMERA's own screen-horizontal axis rather than the fixed world-X axis
  // the old version used. World-X only reads as "screen-horizontal" for a
  // steep, near-overhead camera (the original default follow cam) — once
  // shoulder-surf's close, near-eye-level camera can face any azimuth, a
  // fixed world-X offset from the light is sometimes nearly along the
  // camera's own view axis (collapsing to a near-zero radius — the "can't
  // see anything" direction) and sometimes nearly full-lateral (blowing up
  // to a huge radius — the "looks like daytime" direction), with an
  // arbitrary stretched-ellipse mask in between (the "flashlight cone"
  // that only looked right facing one particular way). Projecting along
  // the camera's actual right vector instead gives the same screen radius
  // no matter which way the camera is yawed, by construction.
  const _camRightVec = new THREE.Vector3(); // Reused camera-right axis for stable screen-space light radii.
  const _lightCameraPosition = new THREE.Vector3(); // Reused camera position for front-of-camera checks on off-screen light sources.
  const _lightViewDirection = new THREE.Vector3(); // Reused forward direction so lights behind the camera are not projected onto the overlay.
  const _lightToSource = new THREE.Vector3(); // Reused camera-to-source vector; avoids per-light allocations.
  function _lightScreenRadius(tx, tz, worldY, tiles, projection = deps) {
    _camRightVec.setFromMatrixColumn(projection.camera.matrixWorld, 0);
    const c = projection.worldToOverlay(tx, worldY, tz);
    const e = projection.worldToOverlay(tx + _camRightVec.x * tiles, worldY + _camRightVec.y * tiles, tz + _camRightVec.z * tiles);
    return Math.hypot(e.x - c.x, e.y - c.y);
  }

  function _lightMaskIntersectsViewport(center, radius, projection, context, x, y, z, worldRadius) {
    if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y) || !(radius > 0) || !Number.isFinite(radius)) return false;
    if (!(worldRadius > 0) || !Number.isFinite(worldRadius)) return false;
    const camera = projection.camera;
    camera.getWorldPosition(_lightCameraPosition);
    camera.getWorldDirection(_lightViewDirection);
    _lightToSource.set(x, y, z).sub(_lightCameraPosition);
    const depth = _lightToSource.dot(_lightViewDirection);
    const near = Number.isFinite(camera.near) ? camera.near : 0;
    const far = Number.isFinite(camera.far) ? camera.far : Infinity;
    // Keep a light while its world-space influence sphere overlaps the camera depth range.
    // Its projected center may leave the near/far clip planes while the soft edge is still visible.
    if (depth <= 0 || depth + worldRadius < near || depth - worldRadius > far) return false;
    const rect = projection.getThreeRect?.();
    const width = Number(rect?.width || context?.canvas?.clientWidth || context?.canvas?.width);
    const height = Number(rect?.height || context?.canvas?.clientHeight || context?.canvas?.height);
    return width > 0 && height > 0
      && center.x + radius >= 0 && center.x - radius <= width
      && center.y + radius >= 0 && center.y - radius <= height;
  }

  function drawLanternMasks() {
    const lctx = deps.lctx;
    // Each carrier's y is used below to project its mask at avatar height;
    // player/NPC movement code already keeps these world positions grounded.
    const cutsceneRoots = window.CutsceneLanternCarriers?.active?.() ? window.CutsceneLanternCarriers.list() : null; // Authored cutscene rigs (e.g. the rescue) carry their own lanterns; the parked real player must not light a second spot.
    const carriers = cutsceneRoots ? [] : [{ x: deps.player.x / deps.TILE, y: deps.getPlayerWorldY() + 0.5, z: deps.player.y / deps.TILE }];
    const currentArea = deps.getCurrentArea();
    if (cutsceneRoots) {
      for (const root of cutsceneRoots) {
        if (!root.visible || !root.parent) continue; // Hidden entrances and despawned rigs carry no light.
        carriers.push({ x: root.position.x, y: root.position.y + 0.5, z: root.position.z, warm: true });
      }
    } else {
      for (const w of deps.npcWalkers) {
        if (w.area === currentArea && w.rec?.tags?.includes('watch')) {
          carriers.push({ x: w.root.position.x, y: w.root.position.y + 0.5, z: w.root.position.z });
        }
      }
    }
    lctx.globalCompositeOperation = 'destination-out';
    for (const c of carriers) {
      const center = deps.worldToOverlay(c.x, c.y, c.z);
      const shineR = _lightScreenRadius(c.x, c.z, c.y, LANTERN_SHINE_TILES);
      if (!_lightMaskIntersectsViewport(center, shineR, deps, lctx, c.x, c.y, c.z, LANTERN_SHINE_TILES)) continue;
      const clarityFrac = Math.min(0.9, LANTERN_CLARITY_TILES / LANTERN_SHINE_TILES);
      const grad = lctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, shineR);
      grad.addColorStop(0,                              'rgba(0,0,0,0.92)');
      grad.addColorStop(clarityFrac,                     'rgba(0,0,0,0.80)');
      grad.addColorStop(Math.min(1, clarityFrac + 0.18), 'rgba(0,0,0,0.28)');
      grad.addColorStop(1,                               'rgba(0,0,0,0)');
      lctx.fillStyle = grad;
      lctx.beginPath();
      lctx.arc(center.x, center.y, shineR, 0, Math.PI * 2);
      lctx.fill();
    }
    lctx.globalCompositeOperation = 'source-over';
    // Cutscene lantern carriers also get a restrained warm glow (same recipe as furniture lights) so the lantern reads even when the sky tint is too light for the cleared mask to show.
    for (const c of carriers) {
      if (!c.warm) continue;
      const center = deps.worldToOverlay(c.x, c.y, c.z);
      const glowR = _lightScreenRadius(c.x, c.z, c.y, LANTERN_SHINE_TILES) * 0.55;
      if (!_lightMaskIntersectsViewport(center, glowR, deps, lctx, c.x, c.y, c.z, LANTERN_SHINE_TILES * 0.55)) continue;
      const glow = lctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, glowR);
      glow.addColorStop(0,   'rgba(255,196,110,0.20)');
      glow.addColorStop(0.4, 'rgba(255,170,80,0.09)');
      glow.addColorStop(1,   'rgba(255,150,60,0)');
      lctx.fillStyle = glow;
      lctx.beginPath();
      lctx.arc(center.x, center.y, glowR, 0, Math.PI * 2);
      lctx.fill();
    }
  }

  // Furniture uses the lantern mask technique, scaled by each real Three.js
  // light's range/intensity, plus a restrained warm glow near the source.
  function drawFurnitureLightMasks(projection = deps) {
    const lctx = projection.lctx;
    const visibleLights = [];
    for (const light of projection.getFurnitureLightSources()) {
      const center = projection.worldToOverlay(light.x, light.y, light.z);
      const shineR = _lightScreenRadius(light.x, light.z, light.y, light.distance, projection);
      if (!_lightMaskIntersectsViewport(center, shineR, projection, lctx, light.x, light.y, light.z, light.distance)) continue;
      visibleLights.push({ light, center, shineR });
    }

    lctx.globalCompositeOperation = 'destination-out';
    for (const { light, center, shineR } of visibleLights) {
      const clarityFrac = Math.min(0.55, Math.max(0.18, 1.15 / light.distance));
      const strength = Math.min(0.94, 0.58 + light.intensity * 0.22);
      const grad = lctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, shineR);
      grad.addColorStop(0,                              `rgba(0,0,0,${strength})`);
      grad.addColorStop(clarityFrac,                    `rgba(0,0,0,${strength * 0.78})`);
      grad.addColorStop(Math.min(1, clarityFrac + 0.3), `rgba(0,0,0,${strength * 0.22})`);
      grad.addColorStop(1,                              'rgba(0,0,0,0)');
      lctx.fillStyle = grad;
      lctx.beginPath();
      lctx.arc(center.x, center.y, shineR, 0, Math.PI * 2);
      lctx.fill();
    }

    lctx.globalCompositeOperation = 'source-over';
    for (const { light, center, shineR } of visibleLights) {
      const glowR = shineR * 0.62;
      const glowAlpha = Math.min(0.18, 0.055 + light.intensity * 0.055);
      const { r, g, b } = light.color;
      const glow = lctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, glowR);
      glow.addColorStop(0,   `rgba(${r},${g},${b},${glowAlpha})`);
      glow.addColorStop(0.4, `rgba(${r},${g},${b},${glowAlpha * 0.45})`);
      glow.addColorStop(1,   `rgba(${r},${g},${b},0)`);
      lctx.fillStyle = glow;
      lctx.beginPath();
      lctx.arc(center.x, center.y, glowR, 0, Math.PI * 2);
      lctx.fill();
    }
  }

  const LIGHTING_OVERLAY_MIN_INTERVAL_MS = 1000 / 60; // Keep camera-following fake lights at display-frame cadence instead of visibly stepping at 10 Hz.
  let _lastLightingOverlayTime = 0;
  function drawLightingOverlay() {
    const lctx = deps.lctx;
    const now = performance.now();
    const lightningAlpha = deps.getLightningAlpha();
    const sceneTransAlpha = deps.getSceneTransAlpha();
    if (now - _lastLightingOverlayTime < LIGHTING_OVERLAY_MIN_INTERVAL_MS && lightningAlpha <= 0 && sceneTransAlpha <= 0) return;
    _lastLightingOverlayTime = now;
    const surface = ensurePresentationSurface({ reason: 'lighting-draw' });
    const rect = surface?.rect || deps.getThreeRect();
    lctx.clearRect(0, 0, rect.width, rect.height);

    const currentArea = deps.getCurrentArea();
    if (currentArea === 'interior' || deps._isBuildingArea(currentArea)) {
      // A warm dim layer gives furniture masks something visible to clear,
      // while the underlying Three.js PointLights still shade nearby models.
      // Ruined forts are gloomier still (never black): their torches matter.
      lctx.fillStyle = window.RuinedForts?.isFortMapId?.(currentArea) ? 'rgba(12,9,14,0.6)' : 'rgba(32,20,10,0.28)';
      lctx.fillRect(0, 0, rect.width, rect.height);
      // The carried lantern remains a local light indoors, including dens and mines.
      drawLanternMasks();
      drawFurnitureLightMasks();
      if (sceneTransAlpha > 0) {
        lctx.fillStyle = `rgba(0,0,0,${sceneTransAlpha})`;
        lctx.fillRect(0, 0, rect.width, rect.height);
      }
      return;
    }

    const { r, g, b, a } = getLightingState();
    drawSkyTint(lctx, rect.width, rect.height, { r, g, b, a });

    drawLanternMasks();
    drawFurnitureLightMasks();

    // Lightning flash on lighting canvas too
    if (lightningAlpha > 0) {
      lctx.fillStyle = `rgba(220, 240, 255, ${lightningAlpha * 0.45})`;
      lctx.fillRect(0, 0, rect.width, rect.height);
    }
    if (sceneTransAlpha > 0) {
      lctx.fillStyle = `rgba(0,0,0,${sceneTransAlpha})`;
      lctx.fillRect(0, 0, rect.width, rect.height);
    }
  }

  // Shared by gameplay and isolated authoring viewports; preserves the game's
  // flat sprite albedo, then applies sky tint and projected fake-light masks.
  function drawSkyTint(lctx, W, H, { r, g, b, a }) {
    // Flat sky tint (ported from ScratchbonesGame's outdoor lighting):
    // screen-blend at low opacity adds warmth/brightness on clear days,
    // multiply-blend once opacity climbs darkens normally toward dusk/night.
    // The opacity transitions through near-zero at phase boundaries, hiding
    // the blend-mode switch.
    lctx.globalCompositeOperation = a < 0.09 ? 'screen' : 'multiply';
    lctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
    lctx.fillRect(0, 0, W, H);
    lctx.globalCompositeOperation = 'source-over';
  }

  // Keyframe stops: [hour, r, g, b, alpha]. Static data — hoisted out of
  // _computeRawLightingState so it isn't reallocated every frame (that
  // function is called unconditionally from gameLoop every non-paused frame).
  const _LIGHTING_STOPS = [
    [6.0,  40,  30, 80, 0.55],  // pre-dawn: deep blue-purple
    [6.5,  220, 100, 40, 0.38], // sunrise: warm orange-red
    [7.5,  240, 160, 60, 0.22], // early morning: golden
    [9.0,  255, 230, 180, 0.08],// morning: near-clear
    [12.0, 255, 245, 210, 0.04],// noon: very clear, slight warm
    [15.0, 255, 225, 160, 0.10],// afternoon: slight golden
    [17.5, 255, 160, 60, 0.28], // late afternoon: amber
    [18.5, 220, 90,  30, 0.42], // sunset: deep orange
    [19.5, 130, 50,  80, 0.52], // dusk: purple-red
    [20.5, 30,  30,  80, 0.62], // early night: dark blue
    [22.0, 10,  10,  40, 0.72], // full night
  ];

  function _computeRawLightingState() {
    return lightingStateFor(window.CalendarSystem.getHour(), deps.calendar);
  }

  function lightingStateFor(hour, calendar = {}) {
    const isRaining = calendar.isRaining;
    const isStorm = isRaining && calendar.rainStrength >= 3;

    const stops = _LIGHTING_STOPS;

    // Interpolate between stops
    let r = 10, g = 10, b = 40, a = 0.72;
    for (let i = 0; i < stops.length - 1; i++) {
      const [h0, r0, g0, b0, a0] = stops[i];
      const [h1, r1, g1, b1, a1] = stops[i + 1];
      if (hour >= h0 && hour <= h1) {
        const t = (hour - h0) / (h1 - h0);
        r = r0 + (r1 - r0) * t;
        g = g0 + (g1 - g0) * t;
        b = b0 + (b1 - b0) * t;
        a = a0 + (a1 - a0) * t;
        break;
      }
    }

    // Overcast weather tint on top
    if (isStorm) { r = r * 0.5 + 30 * 0.5; g = g * 0.5 + 45 * 0.5; b = b * 0.5 + 70 * 0.5; a = Math.min(0.85, a + 0.25); }
    else if (isRaining) { r = r * 0.7 + 50 * 0.3; g = g * 0.7 + 65 * 0.3; b = b * 0.7 + 90 * 0.3; a = Math.min(0.78, a + 0.12); }

    return { r, g, b, a };
  }

  // Smoothed lighting state — eases toward the raw target each frame so the
  // lantern's punched-through clarity (and the sky/ambient tint) fade
  // gradually instead of snapping, most noticeably at the day-rollover
  // instant when getHour() jumps straight from ~22 back to 6.
  let _lightR = 10, _lightG = 10, _lightB = 40, _lightA = 0.72;
  let _lightingInitialized = false;
  function _advanceSmoothedLighting(dt) {
    const raw = _computeRawLightingState();
    if (!_lightingInitialized) {
      _lightR = raw.r; _lightG = raw.g; _lightB = raw.b; _lightA = raw.a;
      _lightingInitialized = true;
      return;
    }
    const tc = 1.5; // seconds — gentle fade, imperceptible as a "step"
    const k = 1 - Math.exp(-dt / tc);
    _lightR += (raw.r - _lightR) * k;
    _lightG += (raw.g - _lightG) * k;
    _lightB += (raw.b - _lightB) * k;
    _lightA += (raw.a - _lightA) * k;
  }

  function getLightingState() {
    return { r: Math.round(_lightR), g: Math.round(_lightG), b: Math.round(_lightB), a: _lightA };
  }

  const waterParticles = [];
  const MAX_PARTICLES = 120;
  function updateWaterParticles(dt) {
    // Spawn particles on flowing trench tiles.
    // _flowingTrenchTiles is rebuilt each sim tick (game.js) so no full
    // grid scan is needed.
    const flowingTiles = deps.getCurrentArea() === 'town' ? deps.getTownFlowingTrenchTiles() : deps.getFlowingTrenchTiles();
    for (const { col, row } of flowingTiles) {
      if (waterParticles.length < MAX_PARTICLES && Math.random() < 0.12) {
        const tx = col * deps.TILE + 10 + Math.random() * (deps.TILE - 20);
        const ty = row * deps.TILE + 8 + Math.random() * (deps.TILE - 16);
        waterParticles.push({
          wx: tx, wy: ty,
          vx: (Math.random() - 0.5) * 4,
          vy: 4 + Math.random() * 12,
          alpha: 0.7 + Math.random() * 0.3,
          radius: 1 + Math.random() * 2.5,
          life: 0,
          maxLife: 0.4 + Math.random() * 0.6,
          type: Math.random() < 0.6 ? 'bubble' : 'foam'
        });
      }
    }
    // Update existing particles
    for (let i = waterParticles.length - 1; i >= 0; i--) {
      const p = waterParticles[i];
      p.wx += p.vx * dt;
      p.wy += p.vy * dt;
      p.life += dt;
      p.alpha = (1 - p.life / p.maxLife) * 0.85;
      // Kill if out of life or off a flowing trench
      const pc = Math.floor(p.wx / deps.TILE);
      const pr = Math.floor(p.wy / deps.TILE);
      const tile = deps.getActiveGrid()[pr]?.[pc]; // Works for signed columns and stepped farm edges.
      const onFlow = tile?.type === deps.TileType.TRENCH && tile.flow;
      if (p.life >= p.maxLife || !onFlow) waterParticles.splice(i, 1);
    }
  }

  const ripples = [];
  function updateRipples(dt) {
    for (let i = ripples.length - 1; i >= 0; i--) {
      ripples[i].age += dt;
      if (ripples[i].age >= ripples[i].maxAge) ripples.splice(i, 1);
    }
  }

  function spawnRipples() {
    const aGrid = deps.getActiveGrid(), aC = deps.getActiveCols(), aR = deps.getActiveRows();
    const minCol = window.GridTileAccessors?.getActiveMinCol?.() ?? 0;
    for (let row = 0; row < aR; row++) {
      for (let col = minCol; col < aC; col++) {
        const tile = aGrid[row]?.[col];
        if (!tile) continue;
        const isWet = (tile.type === deps.TileType.PADDY && tile.water >= 0.5)
          || (tile.type !== deps.TileType.TRENCH && tile.water >= 0.7);
        if (!isWet) continue;
        if (Math.random() < 0.22 && ripples.length < 60) {
          const rx = col * deps.TILE + deps.TILE * 0.3 + Math.random() * deps.TILE * 0.4;
          const ry = row * deps.TILE + deps.TILE * 0.3 + Math.random() * deps.TILE * 0.4;
          ripples.push({ x: rx, y: ry, age: 0, maxAge: 1.2 + Math.random() * 0.8 });
        }
      }
    }
    // Rain ripples: spawn within the visible viewport region
    const calendar = deps.calendar;
    if (calendar.isRaining) {
      const rect = deps.threeContainer.getBoundingClientRect();
      const drops = calendar.rainStrength === 3 ? 8 : 3;
      const camX = deps.getCamX(), camY = deps.getCamY();
      for (let i = 0; i < drops; i++) {
        const rx = (camX - rect.width / 2) + Math.random() * rect.width;
        const ry = (camY - rect.height / 2) + Math.random() * rect.height;
        ripples.push({ x: rx, y: ry, age: 0, maxAge: 0.5 + Math.random() * 0.4 });
      }
    }
  }

  // Ported from ScratchbonesGame's outdoor lightning: a strike sequence is 1
  // flash (520ms fade) or, 30% of the time, 2 flashes — a bright lead
  // strike that cuts to a brief dark gap, then a dimmer second flash.
  const LIGHTNING_AVG_INTERVAL_S = 28; // average seconds between strike sequences during a storm
  let lightningStrikesRemaining = 0;
  let lightningTimer = 6 + Math.random() * 8;
  let lightningDecayRate = 0;
  let lightningGapTimer = 0;
  function updateLightningFlash(dt) {
    const calendar = deps.calendar;
    const stormActive = calendar.isRaining && calendar.rainStrength >= 3;
    if (stormActive && lightningStrikesRemaining <= 0) {
      lightningTimer -= dt;
      if (lightningTimer <= 0) {
        lightningStrikesRemaining = Math.random() < 0.30 ? 2 : 1;
        deps.setLightningAlpha(0.72);
        playThunderSfx();
        lightningDecayRate = 0.72 / (lightningStrikesRemaining > 1 ? 0.09 : 0.52);
        lightningTimer = LIGHTNING_AVG_INTERVAL_S * (0.4 + Math.random() * 1.2);
      }
    }
    if (lightningStrikesRemaining > 0) {
      const currentLightningAlpha = deps.getLightningAlpha();
      if (currentLightningAlpha > 0) {
        deps.setLightningAlpha(Math.max(0, currentLightningAlpha - lightningDecayRate * dt));
        if (deps.getLightningAlpha() <= 0 && lightningStrikesRemaining > 1) lightningGapTimer = 0.055;
      } else if (lightningGapTimer > 0) {
        lightningGapTimer -= dt;
        if (lightningGapTimer <= 0) {
          lightningStrikesRemaining -= 1;
          if (lightningStrikesRemaining > 0) {
            deps.setLightningAlpha(0.52);
            lightningDecayRate = 0.52 / (lightningStrikesRemaining > 1 ? 0.09 : 0.52);
          }
        }
      } else {
        lightningStrikesRemaining = 0;
      }
    }
  }

  // Share the natural storm schedule between rain, sleet artwork and slush depth.
  const STORM_WINDOWS = Object.freeze([Object.freeze({start:11,end:17,strength:3}), Object.freeze({start:19,end:21,strength:2})]);
  const SLEET_MELT_HOURS = 5; // Clear daylight hours needed to melt a full extra cap.
  const SLEET_ACCUMULATION_HOURS = 6; // Full-strength sleet hours needed to double baseline depth.
  let sleetForecastDay = null; // Cache the deterministic forecast once per raw day, not per frame.
  let sleetWindowsSource = null; // Identity of the authoritative saved rain schedule.
  let sleetWindows = STORM_WINDOWS; // Cached current sleet spans; empty on ordinary rain days.
  const NO_SLEET_WINDOWS = Object.freeze([]); // Reuse the dry forecast without per-frame allocations.
  let sleetMorningAmount = 0; // Previous natural evening survives the night.
  let cachedPreviousSleetWindows = NO_SLEET_WINDOWS; // Preserve the observed schedule across the next raw-day boundary.
  let sleetDebugAnchor = null; // Debug-only override starts from the actual depth at the selected clock time.
  const clampSleet = value => Math.max(0, Math.min(1, value));

  function isStormDay(day, season) {
    return deps.seededRandom(day * 373 + 11) < season.stormChance;
  }

  function refreshSleetForecast(day) {
    const source = deps?.calendar?.nextRainWindows; // Save/load already preserves this schedule.
    if (sleetForecastDay === day && sleetWindowsSource === source) return;
    const clock = window.CalendarSystem;
    const storm = raw => {
      const season = clock?.seasonForDay?.(raw);
      return raw >= 1 && season?.name === 'Coldmuck' && typeof deps?.seededRandom === 'function' && isStormDay(raw, season);
    };
    // The live schedule takes precedence over re-rolling a saved day's weather.
    // Preview fixtures may lack it; use the same deterministic fallback as the previous day.
    const windows = Array.isArray(source) ? source : storm(day) ? STORM_WINDOWS : NO_SLEET_WINDOWS;
    sleetWindows = windows.some(span => Number(span?.strength) >= 3)
      ? windows.filter(span => Number.isFinite(span?.start) && Number.isFinite(span?.end) &&
          span.start >= 6 && span.end <= 30 && span.end > span.start && Number(span.strength) > 0)
        .sort((a,b) => a.start-b.start) : NO_SLEET_WINDOWS;
    // Previous natural storms can be reconstructed on load; no new save timer.
    // When we observed the immediately previous schedule, use that actual schedule instead.
    const previousWindows = sleetForecastDay === day - 1 && clock?.seasonForDay?.(day - 1)?.name === 'Coldmuck'
      ? cachedPreviousSleetWindows : storm(day - 1) ? STORM_WINDOWS : NO_SLEET_WINDOWS;
    if (sleetForecastDay !== day) sleetMorningAmount = naturalSleetAt(5.999, previousWindows, 0);
    cachedPreviousSleetWindows = sleetWindows;
    sleetForecastDay = day;
    sleetWindowsSource = source;
  }

  function daylightHours(start, end) {
    return Math.max(0, Math.min(18, end) - Math.max(6, start)); // Civil daylight, excluding dusk/night.
  }

  function naturalSleetAt(hour, windows, initial) {
    const end = hour < 6 ? hour + 24 : hour;
    let value = initial, cursor = 6; // Integrate only forecast boundaries; no hourly or frame loop.
    for (const span of windows) {
      if (end <= cursor) break;
      value = clampSleet(value - daylightHours(cursor, Math.min(end, span.start)) / SLEET_MELT_HOURS);
      if (end <= span.start) return value;
      value = clampSleet(value + Math.max(0, Math.min(end, span.end) - Math.max(cursor, span.start)) * span.strength / (3 * SLEET_ACCUMULATION_HOURS));
      cursor = Math.max(cursor, span.end);
    }
    return clampSleet(value - daylightHours(cursor, end) / SLEET_MELT_HOURS);
  }

  function naturalSlushFraction(day, hour) {
    refreshSleetForecast(day);
    // The five daylight hours before the 11:00 storm clear any previous maximum;
    // therefore yesterday's final depth does not depend on any older forecast.
    return naturalSleetAt(hour, sleetWindows, sleetMorningAmount);
  }

  function absoluteSleetHour(day, hour) {
    return day * 24 + ((hour - 6 + 24) % 24); // Same 06:00 raw-day rollover as CalendarSystem.
  }

  function cumulativeDaylight(absolute) {
    const day = Math.floor(absolute / 24), within = absolute - day * 24;
    return day * 12 + Math.min(12, within); // 06:00–18:00 in represented time.
  }

  function getSlushAccumulation() {
    const day = Number(deps?.calendar?.day), clock = window.CalendarSystem;
    if (!Number.isInteger(day) || day < 1 || clock?.currentSeason?.()?.name !== 'Coldmuck') {
      sleetDebugAnchor = null; // Forced weather cannot carry an old winter's accumulated cap into a new one.
      return 0;
    }
    const hour = Number(clock.getHour());
    if (!Number.isFinite(hour)) return 0;
    const natural = naturalSlushFraction(day, hour);
    if (!debugWeatherOverride) return natural;
    const absolute = absoluteSleetHour(day, hour);
    if (!sleetDebugAnchor || absolute < sleetDebugAnchor.absolute || absolute - sleetDebugAnchor.absolute >= 56 * 24) sleetDebugAnchor = {absolute, amount:natural};
    const anchor = sleetDebugAnchor;
    return clampSleet(debugWeatherOverride === 'storm'
      ? anchor.amount + (absolute - anchor.absolute) / SLEET_ACCUMULATION_HOURS
      : anchor.amount - (cumulativeDaylight(absolute) - cumulativeDaylight(anchor.absolute)) / SLEET_MELT_HOURS);
  }

  function getSleetStrength() {
    const calendar = deps?.calendar;
    if (!calendar?.isRaining || window.CalendarSystem?.currentSeason?.()?.name !== 'Coldmuck') return 0;
    refreshSleetForecast(calendar.day);
    return (debugWeatherOverride ? debugWeatherOverride === 'storm' : sleetWindows.length > 0)
      ? Math.max(0, Number(calendar.rainStrength) || 0) : 0;
  }

  function chooseWeatherForDay() {
    const calendar = deps.calendar;
    const season = window.CalendarSystem.currentSeason();
    deps.applySeasonalGrassAppearance();
    const seed = deps.seededRandom(calendar.day * 991 + season.name.length * 37);
    const hasStorm = isStormDay(calendar.day, season);
    const droughtDays = calendar.day - calendar.lastRainDay;
    const hasRain = hasStorm || seed < season.rainChance || droughtDays >= deps.RAIN_PITY_DAYS;
    calendar.weather = hasStorm ? 'storm' : hasRain ? 'rain' : 'clear';
    calendar.nextRainWindows = [];

    if (hasStorm) {
      calendar.nextRainWindows.push(...STORM_WINDOWS.map(span => ({...span})));
    } else if (hasRain) {
      // A fixed 5-hour window meant even a 'rain' day in the wettest season
      // (Longpour, 70% daily chance) only actually had it raining ~5/24 =
      // 21% of the time — the season label reads "wet" but the
      // moment-to-moment odds of catching rain stayed low. Scale the
      // window length with how rainy the season is so Longpour/Stormtide
      // days visibly rain for a large chunk of the day, while a Deadgrass
      // pity-timer shower stays a brief, isolated event.
      const windowHours = Math.round(4 + season.rainChance * 8);
      const start = 8 + Math.floor(deps.seededRandom(calendar.day * 157) * 6);
      calendar.nextRainWindows.push({ start, end: start + windowHours, strength: 2 });
    }
    if (hasRain) calendar.lastRainDay = calendar.day;
    updateRainState();
  }

  function updateRainState() {
    const calendar = deps.calendar;
    if (debugWeatherOverride) {
      calendar.weather = debugWeatherOverride;
      calendar.isRaining = debugWeatherOverride !== 'clear';
      calendar.rainStrength = debugWeatherOverride === 'storm' ? 3 : debugWeatherOverride === 'rain' ? 2 : 0;
      return;
    }
    const hour = window.CalendarSystem.getHour();
    const activeWindow = calendar.nextRainWindows.find((window) => hour >= window.start && hour < window.end);
    calendar.isRaining = Boolean(activeWindow);
    calendar.rainStrength = activeWindow ? activeWindow.strength : 0;
  }

  // `owner` says who forced the weather: the Testing Arena (default) clears its
  // own override whenever the player is outside the arena, while the Dev
  // Companion's override (for testing weather-gated content anywhere) stays
  // until it is set back to natural. clearDebugWeather(owner) only clears an
  // override that owner set.
  let debugWeatherOwner = null;
  function setDebugWeather(mode = null, owner = 'arena') {
    const next = ['clear', 'rain', 'storm'].includes(mode) ? mode : null; // Existing weather buttons also test sleet in Coldmuck.
    if (next !== debugWeatherOverride) {
      const amount = getSlushAccumulation(), day = Number(deps?.calendar?.day), hour = Number(window.CalendarSystem?.getHour?.());
      sleetDebugAnchor = next && window.CalendarSystem?.currentSeason?.()?.name === 'Coldmuck' && Number.isFinite(day) && Number.isFinite(hour)
        ? {absolute:absoluteSleetHour(day,hour), amount} : null;
    }
    if (!next && debugWeatherOverride && Array.isArray(deps?.calendar?.nextRainWindows)) {
      const windows = deps.calendar.nextRainWindows; // Restore the forecast label as well as precipitation strength.
      deps.calendar.weather = windows.some(span => Number(span?.strength) >= 3) ? 'storm' : windows.length ? 'rain' : 'clear';
    }
    debugWeatherOverride = next;
    debugWeatherOwner = debugWeatherOverride ? String(owner || 'arena') : null;
    updateRainState();
  }

  function clearDebugWeather(owner = 'arena') {
    if (!debugWeatherOverride || debugWeatherOwner !== owner) return false;
    setDebugWeather(null);
    return true;
  }

  function getDebugWeather() {
    return debugWeatherOverride;
  }

  function getDebugWeatherOwner() {
    return debugWeatherOwner;
  }

  window.WeatherFX = {
    init,
    checkForMajorStorm,
    drawLightingOverlay,
    getLightingState,
    lightingStateFor, drawSkyTint, drawFurnitureLightMasks,
    _advanceSmoothedLighting,
    updateWaterParticles,
    updateRipples,
    spawnRipples,
    updateLightningFlash,
    chooseWeatherForDay,
    updateRainState,
    setDebugWeather,
    clearDebugWeather,
    getDebugWeather,
    getDebugWeatherOwner,
    isRaining: () => !!deps?.calendar?.isRaining, // Shared actual forecast/debug weather state for outdoor festival flame emitters.
    getSlushAccumulation, getSleetStrength, // Shared clock-derived surface depth and pooled precipitation artwork.
    getPrecipitationStrength: () => deps?.calendar?.isRaining ? Math.max(0, Number(deps.calendar.rainStrength) || 0) : 0, // Shared active precipitation intensity for Western Slope windblown snow, zero when the weather is clear.
    ensurePresentationSurface,
    getProjection: () => deps, // Camera/worldToOverlay/rect provider for layers drawn above the lighting canvas (js/emissive-light-orbs.js).
    getRenderRecoveryState,
    // Debug/QA only — the player lantern's current on-screen shine radius,
    // to verify it stays roughly constant across camera azimuths instead of
    // collapsing/ballooning with view direction (see _lightScreenRadius).
    debugLanternShineR: () => _lightScreenRadius(deps.player.x / deps.TILE, deps.player.y / deps.TILE, deps.getPlayerWorldY() + 0.5, LANTERN_SHINE_TILES),
  };
})();
