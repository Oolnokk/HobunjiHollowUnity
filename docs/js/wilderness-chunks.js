(() => {
  'use strict';

  // Finite wilderness-zone streaming. The Tothal generator remains the
  // deterministic owner of each complete 200x200 tile blueprint; this module
  // makes 16x16 tile chunks the owner of expensive runtime scene objects.
  // A chunk can therefore be rebuilt from the live grid after a tile edit and
  // discarded when it is outside the player's unload radius without changing
  // maps, landmarks, fog-of-war, routes, or save data.
  const CHUNK_TILES = 16; // Used to convert tile coordinates into stable chunk keys and bounds.
  const EDIT_SEAM_MARGIN_TILES = 4; // Used below to include adjacent chunks only when a terrain edit could touch their 4-tile feature/seam margin.
  const IMMEDIATE_RADIUS = 0; // Keeps only the player's arrival chunk synchronous; surrounding chunks use the paced stream queue.
  const LOW_MEMORY_STREAMING = (() => {
    const deviceMemoryGb = Number(globalThis.navigator?.deviceMemory); // Used to detect browsers that explicitly report a small device-memory budget.
    const coarsePointer = !!globalThis.matchMedia?.('(pointer: coarse)')?.matches; // Used as the mobile fallback when Device Memory is unavailable or rounded.
    return coarsePointer || (Number.isFinite(deviceMemoryGb) && deviceMemoryGb > 0 && deviceMemoryGb <= 6);
  })(); // Used below to reduce wilderness residency and leave GC breathing room on phones/low-memory devices.
  const LOAD_RADIUS = LOW_MEMORY_STREAMING ? 1 : 2; // Used to request a 3x3 mobile/low-memory neighborhood or the normal 5x5 desktop neighborhood.
  const UNLOAD_RADIUS = LOW_MEMORY_STREAMING ? 2 : 3; // Used as a smaller low-memory hysteresis ring so old chunks are released sooner while travel remains stable.
  const STREAM_BUILD_INTERVAL_S = LOW_MEMORY_STREAMING ? 0.2 : 0; // Used by updateActive to pace low-memory chunk allocation to at most five new chunks per second.
  const INACTIVE_UNLOAD_DELAY_S = 4; // Used to free a wilderness scene after the player remains in another area.
  const MAX_STREAM_BUILDS_PER_UPDATE = 1; // Used to cap each eligible streaming tick to a single chunk build.
  // Streamed (not arrival/rebuild) chunks built through config.buildChunkStages
  // are advanced a stage at a time: each frame runs stages until this budget
  // is spent (always at least one), so one chunk's floor/feature/UV-bake/
  // water/grass work spreads over a few frames instead of one long hitch.
  const STAGED_BUILD_FRAME_BUDGET_MS = LOW_MEMORY_STREAMING ? 3 : 6;
  const DEBUG_REFRESH_MS = 250; // Used to keep mobile diagnostic text inexpensive.

  let deps = null; // Receives the current-area/player accessors supplied by game.js.
  const zones = new Map(); // Stores one ZoneChunkController per built wilderness map.
  let debugVisible = false; // Controls the optional in-world chunk cages and fixed diagnostic overlay.
  let lastDebugRefreshAt = 0; // Throttles DOM diagnostic updates.
  let lastResidencyAudit = null; // Stores the latest button-driven orphan/out-of-radius chunk scan for mobile copy/reporting.

  function init(injectedDeps) {
    deps = injectedDeps;
    wireDebugUi();
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function chunkKey(cx, cz) {
    return cx + ',' + cz;
  }

  function tileToChunk(tile) {
    return Math.floor(Number(tile) / CHUNK_TILES);
  }

  function parseChunkKey(key) {
    const pair = String(key).split(',').map(Number);
    return { cx: pair[0], cz: pair[1] };
  }

  function chebyshev(ax, az, bx, bz) {
    return Math.max(Math.abs(ax - bx), Math.abs(az - bz));
  }

  function disposeTaggedChunkObjects(group) {
    group?.traverse?.(object => {
      if (object.userData?.wildernessChunkOwnsGeometry) object.geometry?.dispose?.();
      if (object.userData?.wildernessChunkOwnsMaterial) {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (window.TerrainTileMaterials?.isCachedMaterial?.(material)) continue; // A chunk never owns persistent terrain materials shared by other zones.
          const pooled = texture => window.TerrainTileMaterials?.isSharedTexture?.(texture) === true; // Shared PNG textures outlive individual chunk materials.
          if (material?.map && !material.map.userData?.chunkJigsawShared && !pooled(material.map)) material.map.dispose?.();
          for (const uniform of Object.values(material?.uniforms || {})) {
            const texture = uniform?.value; // Keeps cached PNGs and ref-counted Jigsaw textures alive until their actual owner releases them.
            if (texture?.isTexture && !texture.userData?.chunkJigsawShared && !pooled(texture)) texture.dispose?.();
          }
          material?.dispose?.(); // Jigsaw-clone dispose listeners release their own ref-counted sampler lease.
        }
      }
      if (object.userData?.mergedWaterStatKey) {
        window.MergedWaterRenderer?.clearStats?.(object.userData.mergedWaterStatKey);
      }
    });
  }

  function makeDebugCage(record, isPlayerChunk) {
    if (!debugVisible || !window.THREE || record.debugCage) return;
    const width = record.bounds.colEnd - record.bounds.colStart;
    const depth = record.bounds.rowEnd - record.bounds.rowStart;
    const box = new THREE.BoxGeometry(width, 32, depth);
    const edges = new THREE.EdgesGeometry(box);
    box.dispose();
    const material = new THREE.LineBasicMaterial({
      color: isPlayerChunk ? 0xffd54a : 0x46e58b,
      transparent: true,
      opacity: isPlayerChunk ? 0.95 : 0.5,
      depthTest: false,
    });
    const cage = new THREE.LineSegments(edges, material);
    cage.name = 'WildernessChunkDebug_' + record.key;
    cage.position.set(
      (record.bounds.colStart + record.bounds.colEnd) * 0.5,
      15,
      (record.bounds.rowStart + record.bounds.rowEnd) * 0.5
    );
    cage.renderOrder = 10000;
    cage.userData.wildernessChunkDebug = true;
    cage.userData.wildernessChunkOwnsGeometry = true;
    cage.userData.wildernessChunkOwnsMaterial = true;
    record.group.add(cage);
    record.debugCage = cage;
  }

  function removeDebugCage(record) {
    if (!record?.debugCage) return;
    record.group.remove(record.debugCage);
    record.debugCage.geometry?.dispose?.();
    record.debugCage.material?.dispose?.();
    record.debugCage = null;
  }

  function updateDebugCage(record, isPlayerChunk) {
    if (!debugVisible) {
      removeDebugCage(record);
      return;
    }
    makeDebugCage(record, isPlayerChunk);
    const material = record.debugCage?.material;
    if (!material) return;
    material.color.setHex(isPlayerChunk ? 0xffd54a : 0x46e58b);
    material.opacity = isPlayerChunk ? 0.95 : 0.5;
  }

  class ZoneChunkController {
    constructor(config) {
      this.mapId = config.mapId;
      this.scene = config.scene;
      this.cols = config.cols;
      this.rows = config.rows;
      this.buildChunk = config.buildChunk;
      this.buildChunkStages = typeof config.buildChunkStages === 'function' ? config.buildChunkStages : null; // Optional generator form of buildChunk used for paced streaming.
      this.staged = null; // At most one in-progress staged build: { key, cx, cz, bounds, group, ctx, iterator, startedAt, workMs, steps }.
      this.stagedCancels = 0;
      this.failedUntil = new Map(); // Backs off failed allocations instead of retrying/logging every frame.
      this.disposeChunk = config.disposeChunk || (record => disposeTaggedChunkObjects(record.group));
      this.onChunkLoaded = config.onChunkLoaded || null;
      this.onChunkUnloaded = config.onChunkUnloaded || null;
      this.loaded = new Map(); // Holds only currently resident THREE scene chunks.
      this.queue = new Map(); // Holds requested-but-not-yet-built chunk coordinates.
      this.centerCx = null;
      this.centerCz = null;
      this.inactiveSeconds = 0;
      this.streamCooldownSeconds = 0; // Used by updateActive to leave idle/GC time between low-memory chunk builds.
      this.builds = 0;
      this.unloads = 0;
      this.rebuilds = 0;
      this.neighborRebuildsAvoided = 0; // Accumulates loaded halo chunks skipped by the seam-bounded edit rebuild.
      this.totalBuildMs = 0;
      this.lastBuildMs = 0;
      this.maxCx = Math.max(0, Math.ceil(this.cols / CHUNK_TILES) - 1);
      this.maxCz = Math.max(0, Math.ceil(this.rows / CHUNK_TILES) - 1);
    }

    validChunk(cx, cz) {
      return cx >= 0 && cz >= 0 && cx <= this.maxCx && cz <= this.maxCz;
    }

    boundsFor(cx, cz) {
      return {
        colStart: cx * CHUNK_TILES,
        rowStart: cz * CHUNK_TILES,
        colEnd: Math.min(this.cols, (cx + 1) * CHUNK_TILES),
        rowEnd: Math.min(this.rows, (cz + 1) * CHUNK_TILES),
      };
    }

    enqueue(cx, cz, distance) {
      if (!this.validChunk(cx, cz)) return;
      const key = chunkKey(cx, cz);
      if (this.loaded.has(key) || this.staged?.key === key) return;
      if ((this.failedUntil.get(key) || 0) > performance.now()) return;
      const existing = this.queue.get(key);
      if (!existing || distance < existing.distance) this.queue.set(key, { key, cx, cz, distance });
    }

    enqueueNeighborhood(centerCx, centerCz) {
      for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
        for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
          const distance = Math.max(Math.abs(dx), Math.abs(dz));
          this.enqueue(centerCx + dx, centerCz + dz, distance);
        }
      }
    }

    createChunkGroup(cx, cz) {
      const group = new THREE.Group();
      group.name = 'WildernessChunk_' + this.mapId + '_' + cx + '_' + cz;
      group.userData.wildernessChunk = true;
      group.userData.wildernessChunkMapId = this.mapId;
      group.userData.wildernessChunkX = cx;
      group.userData.wildernessChunkZ = cz;
      group.userData.wildernessChunkBounds = this.boundsFor(cx, cz);
      this.scene.add(group);
      return group;
    }

    finishLoad(key, cx, cz, bounds, group, payload, buildMs) {
      const record = { key, cx, cz, bounds, group, payload: payload || {}, buildMs, loadedAt: performance.now(), debugCage: null };
      this.loaded.set(key, record);
      residencyVersion++;
      this.failedUntil.delete(key);
      this.builds++;
      this.lastBuildMs = buildMs;
      this.totalBuildMs += buildMs;
      this.onChunkLoaded?.(record);
      updateDebugCage(record, cx === this.centerCx && cz === this.centerCz);
      return record;
    }

    failLoad(ctx, error) {
      const { key, cx, cz, bounds, group } = ctx; // Preserves partial payloads for the normal registry/resource cleanup owner.
      const record = this.loaded.get(key) || { key, cx, cz, bounds, group, payload: ctx.payload || {}, debugCage: null }; // Also handles an integration hook throwing after finishLoad registered the chunk.
      this.loaded.delete(key);
      residencyVersion++;
      this.queue.delete(key);
      this.failedUntil.set(key, performance.now() + 5000);
      try { this.onChunkUnloaded?.(record); } catch (cleanupError) { console.error('[wilderness-chunks] failed-build detach', cleanupError); }
      try { this.disposeChunk(record); } catch (cleanupError) { console.error('[wilderness-chunks] failed-build dispose', cleanupError); }
      this.scene.remove(group);
      group.clear?.();
      console.error('[wilderness-chunks] failed ' + this.mapId + ' ' + key, error);
      window.__farmLog?.('[wilderness-chunks] failed ' + this.mapId + ' ' + key + ': ' + error.message, 'warn');
      return null;
    }

    load(cx, cz) {
      if (!this.validChunk(cx, cz)) return null;
      const key = chunkKey(cx, cz);
      if (this.loaded.has(key)) return this.loaded.get(key);
      if (this.staged?.key === key) return this.stepStaged(Infinity); // Something needs this chunk now: finish its paced build synchronously.
      this.queue.delete(key);
      const bounds = this.boundsFor(cx, cz);
      const group = this.createChunkGroup(cx, cz);
      const startedAt = performance.now();
      const ctx = { mapId: this.mapId, key, cx, cz, bounds, group, payload: null }; // Retains cleanup bookkeeping even when the builder throws.
      try {
        const payload = this.buildChunk(ctx) || {};
        ctx.payload = payload;
        return this.finishLoad(key, cx, cz, bounds, group, payload, performance.now() - startedAt);
      } catch (error) {
        return this.failLoad(ctx, error);
      }
    }

    beginStaged(cx, cz) {
      const key = chunkKey(cx, cz);
      this.queue.delete(key);
      const bounds = this.boundsFor(cx, cz);
      const group = this.createChunkGroup(cx, cz);
      const ctx = { mapId: this.mapId, key, cx, cz, bounds, group, payload: null };
      try {
        this.staged = { key, cx, cz, bounds, group, ctx, iterator: this.buildChunkStages(ctx), workMs: 0, steps: 0 };
      } catch (error) {
        this.staged = null;
        this.failLoad(ctx, error);
      }
    }

    // Advances the in-progress staged build until it completes or budgetMs of
    // work has been spent this call. Returns the finished record, if any.
    stepStaged(budgetMs) {
      const staged = this.staged;
      if (!staged) return null;
      const callStart = performance.now();
      try {
        for (;;) {
          const stepStart = performance.now();
          const result = staged.iterator.next();
          staged.workMs += performance.now() - stepStart;
          staged.steps++;
          if (result.done) {
            this.staged = null;
            return this.finishLoad(staged.key, staged.cx, staged.cz, staged.bounds, staged.group, result.value || staged.ctx.payload, staged.workMs);
          }
          if (performance.now() - callStart >= budgetMs) return null;
        }
      } catch (error) {
        this.staged = null;
        try { staged.iterator.return?.(); } catch (_) {}
        return this.failLoad(staged.ctx, error);
      }
    }

    // Abandons a half-built staged chunk. Anything its stages already
    // registered (vegetation/rock tiles, climb branches, owned GPU resources)
    // is released through the same unload hooks a finished chunk uses, with
    // whatever partial payload the stages had filled in.
    cancelStaged() {
      const staged = this.staged;
      if (!staged) return false;
      this.staged = null;
      try { staged.iterator.return?.(); } catch (_) {}
      const record = { key: staged.key, cx: staged.cx, cz: staged.cz, bounds: staged.bounds, group: staged.group, payload: staged.ctx.payload || {}, debugCage: null };
      try { this.onChunkUnloaded?.(record); } catch (error) { console.error('[wilderness-chunks] staged cancel detach failed ' + staged.key, error); }
      this.disposeChunk(record);
      this.scene.remove(staged.group);
      staged.group.clear?.();
      residencyVersion++; // Cancelling a partially built chunk changes scene residency.
      this.stagedCancels++;
      return true;
    }

    unload(key) {
      const record = this.loaded.get(key);
      if (!record) return false;
      this.onChunkUnloaded?.(record);
      this.disposeChunk(record);
      this.scene.remove(record.group);
      record.group.clear?.();
      this.loaded.delete(key);
      residencyVersion++;
      this.unloads++;
      return true;
    }

    unloadOutside(centerCx, centerCz) {
      // Map iteration is safe to delete the current entry from mid-loop (per
      // spec, only entries not yet visited could be affected, and unload()
      // only ever removes the key currently being visited), so this no
      // longer needs to spread either Map into a throwaway array first —
      // this runs every frame the zone is active, not just on chunk-boundary
      // crossings. That holds only while the onChunkUnloaded callback unload()
      // invokes does not itself add to or remove from this.loaded; a consumer
      // that ever needs to must take a snapshot here instead.
      for (const [key, record] of this.loaded) {
        if (chebyshev(record.cx, record.cz, centerCx, centerCz) > UNLOAD_RADIUS) this.unload(key);
      }
      for (const [key, request] of this.queue) {
        if (chebyshev(request.cx, request.cz, centerCx, centerCz) > LOAD_RADIUS) this.queue.delete(key);
      }
      if (this.staged && chebyshev(this.staged.cx, this.staged.cz, centerCx, centerCz) > LOAD_RADIUS) this.cancelStaged();
    }

    unloadAll() {
      this.cancelStaged();
      this.queue.clear();
      this.failedUntil.clear();
      for (const key of [...this.loaded.keys()]) this.unload(key);
      this.centerCx = null;
      this.centerCz = null;
      this.streamCooldownSeconds = 0;
    }

    setCenter(col, row) {
      const centerCx = clamp(tileToChunk(col), 0, this.maxCx);
      const centerCz = clamp(tileToChunk(row), 0, this.maxCz);
      const changed = centerCx !== this.centerCx || centerCz !== this.centerCz; // Stationary players need no static neighborhood traversal.
      if (!changed) {
        if (this.failedUntil.size) {
          let retry = false; // Requeue allocations once their existing five-second failure backoff expires.
          const now = performance.now(); // Only read the clock while there are failed chunks to revisit.
          for (const [key, until] of this.failedUntil) {
            if (until > now) continue;
            this.failedUntil.delete(key);
            retry = true;
          }
          if (retry) this.enqueueNeighborhood(centerCx, centerCz);
        }
        return;
      }
      this.centerCx = centerCx;
      this.centerCz = centerCz;
      this.enqueueNeighborhood(centerCx, centerCz);
      this.unloadOutside(centerCx, centerCz);
      for (const record of this.loaded.values()) {
        updateDebugCage(record, record.cx === centerCx && record.cz === centerCz);
      }
    }

    prime(col, row) {
      this.inactiveSeconds = 0;
      this.setCenter(col, row);
      const requests = [];
      for (let dz = -IMMEDIATE_RADIUS; dz <= IMMEDIATE_RADIUS; dz++) {
        for (let dx = -IMMEDIATE_RADIUS; dx <= IMMEDIATE_RADIUS; dx++) {
          const cx = this.centerCx + dx;
          const cz = this.centerCz + dz;
          if (!this.validChunk(cx, cz)) continue;
          requests.push({ cx, cz, distance: Math.max(Math.abs(dx), Math.abs(dz)) });
        }
      }
      requests.sort((a, b) => a.distance - b.distance || a.cz - b.cz || a.cx - b.cx);
      for (const request of requests) this.load(request.cx, request.cz);
      this.enqueueNeighborhood(this.centerCx, this.centerCz);
      this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
      refreshDebugText(true);
      return this;
    }

    updateActive(col, row, dt = 0) {
      this.inactiveSeconds = 0;
      this.setCenter(col, row);
      const elapsed = Math.max(0, Number(dt) || 0); // Used to count down the low-memory allocation interval without tying it to frame rate.
      this.streamCooldownSeconds = Math.max(0, this.streamCooldownSeconds - elapsed);
      if (this.staged) {
        // A paced build is mid-flight: keep advancing it; the next queued chunk
        // starts only once it has finished.
        if (this.stepStaged(STAGED_BUILD_FRAME_BUDGET_MS)) this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
        return;
      }
      if (!this.queue.size) return; // Steady state once the neighborhood is fully streamed in — skip the array copy/sort below entirely.
      if (this.streamCooldownSeconds > 0) return; // Low-memory mode still unloads every frame above, but delays the next allocation-heavy build.
      const queue = [...this.queue.values()]
        .sort((a, b) => a.distance - b.distance || a.cz - b.cz || a.cx - b.cx);
      if (this.buildChunkStages) {
        this.beginStaged(queue[0].cx, queue[0].cz);
        if (this.stepStaged(STAGED_BUILD_FRAME_BUDGET_MS)) this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
        return;
      }
      for (let i = 0; i < Math.min(MAX_STREAM_BUILDS_PER_UPDATE, queue.length); i++) {
        this.load(queue[i].cx, queue[i].cz);
      }
      this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
    }

    updateInactive(dt) {
      this.inactiveSeconds += Math.max(0, Number(dt) || 0);
      if (this.inactiveSeconds >= INACTIVE_UNLOAD_DELAY_S && (this.loaded.size || this.staged || this.queue.size)) this.unloadAll();
    }

    rebuild(col = null, row = null) {
      // A paced build started before this edit may already hold stale tile
      // data; drop it and let it stream in again from the current grid.
      const restaged = this.staged ? { cx: this.staged.cx, cz: this.staged.cz } : null;
      if (restaged && this.cancelStaged() && this.centerCx != null) {
        this.enqueue(restaged.cx, restaged.cz, chebyshev(restaged.cx, restaged.cz, this.centerCx, this.centerCz));
      }
      let keys;
      if (Number.isFinite(col) && Number.isFinite(row)) {
        const targetCx = tileToChunk(col);
        const targetCz = tileToChunk(row);
        const localCol = col - targetCx * CHUNK_TILES; // Determines whether the edited tile can affect a neighboring chunk's horizontal seam.
        const localRow = row - targetCz * CHUNK_TILES; // Determines whether its vertical seam and any diagonal neighbor need rebuilding.
        let oldHaloSize = 0; // Counts the previously unconditional 3x3 rebuild candidates for mobile savings diagnostics.
        keys = [];
        for (const record of this.loaded.values()) {
          const dx = record.cx - targetCx;
          const dz = record.cz - targetCz;
          if (Math.abs(dx) > 1 || Math.abs(dz) > 1) continue;
          oldHaloSize++;
          if (dx < 0 && localCol >= EDIT_SEAM_MARGIN_TILES) continue;
          if (dx > 0 && localCol < CHUNK_TILES - EDIT_SEAM_MARGIN_TILES) continue;
          if (dz < 0 && localRow >= EDIT_SEAM_MARGIN_TILES) continue;
          if (dz > 0 && localRow < CHUNK_TILES - EDIT_SEAM_MARGIN_TILES) continue;
          keys.push(record.key);
        }
        this.neighborRebuildsAvoided += oldHaloSize - keys.length;
      } else {
        keys = [...this.loaded.keys()];
      }
      const coords = keys.map(parseChunkKey);
      for (const key of keys) this.unload(key);
      coords.sort((a, b) =>
        chebyshev(a.cx, a.cz, this.centerCx, this.centerCz) -
        chebyshev(b.cx, b.cz, this.centerCx, this.centerCz)
      );
      if (LOW_MEMORY_STREAMING) {
        const immediate = coords.shift(); // Used to restore the nearest edited chunk immediately while the seam halo returns through the paced queue.
        if (immediate) this.load(immediate.cx, immediate.cz);
        for (const coord of coords) {
          const distance = chebyshev(coord.cx, coord.cz, this.centerCx, this.centerCz); // Used to keep staged rebuilds ordered consistently with ordinary neighborhood loads.
          if (distance <= LOAD_RADIUS) this.enqueue(coord.cx, coord.cz, distance);
        }
        this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
      } else {
        for (const coord of coords) this.load(coord.cx, coord.cz);
      }
      this.rebuilds += keys.length;
      refreshDebugText(true);
      return keys.length;
    }

    attachObject(col, row, object) {
      const record = this.loaded.get(chunkKey(tileToChunk(col), tileToChunk(row)));
      if (!record || !object) return false;
      record.group.add(object);
      return true;
    }

    snapshot() {
      return {
        mapId: this.mapId,
        chunkTiles: CHUNK_TILES,
        center: this.centerCx == null ? null : { x: this.centerCx, z: this.centerCz },
        loaded: this.loaded.size,
        queued: this.queue.size,
        builds: this.builds,
        unloads: this.unloads,
        rebuilds: this.rebuilds,
        neighborRebuildsAvoided: this.neighborRebuildsAvoided, // Visible in WildernessChunks.snapshot() without browser DevTools.
        editSeamMarginTiles: EDIT_SEAM_MARGIN_TILES,
        lastBuildMs: Number(this.lastBuildMs.toFixed(2)),
        averageBuildMs: this.builds ? Number((this.totalBuildMs / this.builds).toFixed(2)) : 0,
        loadRadius: LOAD_RADIUS,
        unloadRadius: UNLOAD_RADIUS,
        immediateRadius: IMMEDIATE_RADIUS,
        lowMemoryStreaming: LOW_MEMORY_STREAMING,
        streamBuildIntervalMs: Math.round(STREAM_BUILD_INTERVAL_S * 1000),
        stagedBuild: this.staged ? { key: this.staged.key, steps: this.staged.steps, workMs: Number(this.staged.workMs.toFixed(2)) } : null,
        stagedCancels: this.stagedCancels,
        failedChunks: this.failedUntil.size,
        stagedFrameBudgetMs: this.buildChunkStages ? STAGED_BUILD_FRAME_BUDGET_MS : null,
      };
    }
  }

  function createZone(config) {
    destroyZone(config.mapId);
    const controller = new ZoneChunkController(config);
    zones.set(config.mapId, controller);
    if (Number.isFinite(config.focusCol) && Number.isFinite(config.focusRow)) {
      controller.prime(config.focusCol, config.focusRow);
    }
    refreshDebugText(true);
    return controller;
  }

  function destroyZone(mapId) {
    const controller = zones.get(mapId);
    if (!controller) return false;
    controller.unloadAll();
    zones.delete(mapId);
    refreshDebugText(true);
    return true;
  }

  function primeZone(mapId, col, row) {
    return zones.get(mapId)?.prime(col, row) || null;
  }

  const cinematicRegions = new Map(); // Temporary scripted scenes pin streaming to their own footprint, independent of the hidden player.
  function pinCinematicRegion(mapId, bounds) {
    const controller = zones.get(mapId); // Uses the existing chunk builder/disposal owner rather than a second terrain renderer.
    if (!controller) return () => {};
    const region = { ...bounds, col: bounds.focusCol ?? (bounds.minCol + bounds.maxCol) / 2, row: bounds.focusRow ?? (bounds.minRow + bounds.maxRow) / 2 }; // Player focus chooses the one chunk held during playback.
    cinematicRegions.set(mapId, region);
    controller.cancelStaged();
    controller.queue.clear();
    controller.centerCx = clamp(tileToChunk(region.col), 0, controller.maxCx);
    controller.centerCz = clamp(tileToChunk(region.row), 0, controller.maxCz);
    for (const [key, record] of controller.loaded) if (!bounds.loadWholeMap && (record.cx !== controller.centerCx || record.cz !== controller.centerCz)) controller.unload(key);
    if (bounds.loadWholeMap) { // Small isolated cinematic maps keep their whole stage and surrounding forest ready; no neighboring world zone is loaded.
      for (let cz = 0; cz <= controller.maxCz; cz++) for (let cx = 0; cx <= controller.maxCx; cx++) controller.load(cx, cz);
    } else controller.load(controller.centerCx, controller.centerCz); // Only the player's current chunk is resident throughout the rescue.
    controller.inactiveSeconds = 0;
    return () => { if (cinematicRegions.get(mapId) === region) { cinematicRegions.delete(mapId); controller.centerCx = controller.centerCz = null; } }; // Completion/error returns streaming to the live player.
  }

  function rebuildZone(mapId, col = null, row = null) {
    return zones.get(mapId)?.rebuild(col, row) || 0;
  }

  function attachObject(mapId, col, row, object) {
    return zones.get(mapId)?.attachObject(col, row, object) || false;
  }

  function update(dt) {
    if (!deps) return;
    const area = deps.getCurrentArea?.();
    const active = deps.isZoneArea?.(area) ? zones.get(area) : null;
    const player = deps.player;
    globalThis.PlayerTileEvents?.update(area, player?.x, player?.y, deps.TILE); // One authoritative tile observation per game frame, including interiors/area transitions.
    const validPlayerPosition = !!player && Number.isFinite(player.x) && Number.isFinite(player.y)
      && Number.isFinite(deps.TILE) && deps.TILE > 0; // Protects static residency against transient invalid coordinates during transitions.
    for (const controller of zones.values()) {
      if (controller === active && player) {
        const region = cinematicRegions.get(controller.mapId); // Scripted loading/playback has priority over gameplay coordinates.
        if (region || !validPlayerPosition) controller.inactiveSeconds = 0; // Preserve resident chunks during cinematic pins or invalid-position frames.
        else controller.updateActive(player.x / deps.TILE, player.y / deps.TILE, dt);
      } else {
        controller.updateInactive(dt);
      }
    }
    refreshDebugText(false);
  }

  let residencyVersion = 0; // Bumped on any chunk load/unload; lets render-only caches rescan on change instead of by timer.

  function snapshot() {
    return {
      chunkTiles: CHUNK_TILES,
      loadRadius: LOAD_RADIUS,
      unloadRadius: UNLOAD_RADIUS,
      lowMemoryStreaming: LOW_MEMORY_STREAMING,
      streamBuildIntervalMs: Math.round(STREAM_BUILD_INTERVAL_S * 1000),
      debugVisible,
      activeArea: deps?.getCurrentArea?.() || null,
      lastResidencyAudit,
      zones: [...zones.values()].map(controller => controller.snapshot()),
    };
  }

  function auditResidency() {
    const activeArea = deps?.getCurrentArea?.() || null;
    const issues = []; // Collects concrete scene/registry mismatches found during this audit.
    const zoneReports = [];
    for (const controller of zones.values()) {
      const expectedGroups = new Set([...controller.loaded.values()].map(record => record.group)); // Used to distinguish registered groups from leaked scene groups.
      const sceneGroups = controller.scene?.children?.filter(child => child.userData?.wildernessChunk) || [];
      const orphanGroups = sceneGroups.filter(group => !expectedGroups.has(group));
      const objectCounts = {}; // Counts resident chunk descendants by useful render/object type for the mobile report.
      for (const record of controller.loaded.values()) {
        record.group.traverse(object => {
          if (object === record.group || object.userData?.wildernessChunkDebug) return;
          const name = String(object.name || '').toLowerCase();
          const type = object.userData?.mergedWaterStatKey ? 'water'
            : /grass|foliage|shrub|bush|tree/.test(name) ? 'foliage'
            : /floor|terrain|ground|cliff|path/.test(name) ? 'terrain'
            : object.isInstancedMesh ? 'instanced'
            : object.isMesh ? 'mesh'
            : object.type || 'object';
          objectCounts[type] = (objectCounts[type] || 0) + 1;
        });
      }
      const escapedSpatialObjects = []; // Holds named spatial-chunk objects that are not descendants of any registered chunk group.
      controller.scene?.traverse?.(object => {
        if (!/__spatial_chunk_|wildernesschunk_/i.test(String(object.name || '')) || expectedGroups.has(object)) return;
        let parent = object.parent;
        while (parent && parent !== controller.scene && !expectedGroups.has(parent)) parent = parent.parent;
        if (!expectedGroups.has(parent)) escapedSpatialObjects.push(object.name || '(unnamed spatial object)');
      });
      const detachedRecords = [...controller.loaded.values()].filter(record => record.group.parent !== controller.scene);
      const outOfRadius = controller.centerCx == null ? [] : [...controller.loaded.values()].filter(record =>
        chebyshev(record.cx, record.cz, controller.centerCx, controller.centerCz) > UNLOAD_RADIUS
      );
      const queuedOutOfRadius = controller.centerCx == null ? [] : [...controller.queue.values()].filter(request =>
        chebyshev(request.cx, request.cz, controller.centerCx, controller.centerCz) > LOAD_RADIUS
      );
      const duplicateKeys = [];
      const seenSceneKeys = new Set(); // Used to detect multiple live THREE groups claiming the same chunk coordinate.
      for (const group of sceneGroups) {
        const key = chunkKey(group.userData.wildernessChunkX, group.userData.wildernessChunkZ);
        if (seenSceneKeys.has(key)) duplicateKeys.push(key);
        seenSceneKeys.add(key);
        if (group.userData.wildernessChunkMapId !== controller.mapId) {
          issues.push(`${controller.mapId}: foreign group ${group.name || key} claims ${group.userData.wildernessChunkMapId}`);
        }
      }
      const inactiveOverdue = controller.mapId !== activeArea
        && controller.inactiveSeconds >= INACTIVE_UNLOAD_DELAY_S && controller.loaded.size > 0;
      if (orphanGroups.length) issues.push(`${controller.mapId}: ${orphanGroups.length} orphan chunk group(s)`);
      if (escapedSpatialObjects.length) issues.push(`${controller.mapId}: ${escapedSpatialObjects.length} spatial-chunk object(s) escaped registered groups`);
      if (detachedRecords.length) issues.push(`${controller.mapId}: ${detachedRecords.length} registered group(s) detached/wrong-scene`);
      if (outOfRadius.length) issues.push(`${controller.mapId}: ${outOfRadius.length} loaded beyond unload radius ${UNLOAD_RADIUS}`);
      if (queuedOutOfRadius.length) issues.push(`${controller.mapId}: ${queuedOutOfRadius.length} queued beyond load radius ${LOAD_RADIUS}`);
      if (duplicateKeys.length) issues.push(`${controller.mapId}: duplicate scene chunk key(s) ${duplicateKeys.join(',')}`);
      if (inactiveOverdue) issues.push(`${controller.mapId}: ${controller.loaded.size} chunk(s) still resident after ${controller.inactiveSeconds.toFixed(1)}s inactive`);
      zoneReports.push({
        mapId: controller.mapId, active: controller.mapId === activeArea,
        center: controller.centerCx == null ? null : `${controller.centerCx},${controller.centerCz}`,
        registered: controller.loaded.size, sceneGroups: sceneGroups.length,
        objectCounts,
        orphanGroups: orphanGroups.map(group => group.name || '(unnamed)'),
        escapedSpatialObjects,
        detachedKeys: detachedRecords.map(record => record.key),
        outOfRadiusKeys: outOfRadius.map(record => record.key),
        queuedOutOfRadiusKeys: queuedOutOfRadius.map(request => request.key),
        duplicateKeys, inactiveSeconds: Number(controller.inactiveSeconds.toFixed(1)),
      });
    }
    lastResidencyAudit = { at: Date.now(), activeArea, ok: issues.length === 0, issues, zones: zoneReports };
    const text = formatResidencyAudit(lastResidencyAudit);
    window.__farmLog?.(text, issues.length ? 'warn' : 'info', 'chunks');
    const status = document.getElementById('wildernessChunkStatus');
    if (status && status.textContent !== text) status.textContent = text; // Unchanged text would still queue a childList mutation for every body-wide observer.
    return lastResidencyAudit;
  }

  function formatResidencyAudit(audit = lastResidencyAudit) {
    if (!audit) return 'Chunk residency audit has not run.';
    const lines = [`Chunk residency audit: ${audit.ok ? 'PASS' : `FAIL (${audit.issues.length})`} active=${audit.activeArea || '(none)'}`];
    for (const zone of audit.zones) {
      const objectSummary = Object.entries(zone.objectCounts).sort((a, b) => b[1] - a[1]).map(([type, count]) => `${type}:${count}`).join(',');
      lines.push(`${zone.mapId}${zone.active ? '*' : ''}: center=${zone.center || '-'} registry=${zone.registered} scene=${zone.sceneGroups} inactive=${zone.inactiveSeconds}s objects=[${objectSummary || 'none'}]`);
    }
    if (audit.issues.length) lines.push(...audit.issues.map(issue => `! ${issue}`));
    else lines.push('No orphan, detached, duplicate, out-of-radius, or overdue inactive chunk groups found.');
    return lines.join('\n');
  }

  function ensureDebugOverlay() {
    let overlay = document.getElementById('wildernessChunkDebugOverlay');
    if (overlay) return overlay;
    overlay = document.createElement('pre');
    overlay.id = 'wildernessChunkDebugOverlay';
    overlay.style.cssText = [
      'position:fixed', 'left:8px', 'top:8px', 'z-index:100000',
      'margin:0', 'padding:7px 9px', 'max-width:min(90vw,420px)',
      'background:rgba(4,10,8,.88)', 'border:1px solid rgba(70,229,139,.7)',
      'border-radius:6px', 'color:#dfffea', 'font:11px/1.35 ui-monospace,monospace',
      'pointer-events:none', 'white-space:pre-wrap',
    ].join(';');
    document.body.appendChild(overlay);
    return overlay;
  }

  function debugLines() {
    const data = snapshot();
    const lines = [
      'Wilderness chunks: ' + CHUNK_TILES + 'x' + CHUNK_TILES + ' tiles',
      'mode=' + (data.lowMemoryStreaming ? 'low-memory' : 'standard') +
        ' active=' + (data.activeArea || '(none)') +
        ' load=' + LOAD_RADIUS + ' unload=' + UNLOAD_RADIUS +
        ' pace=' + data.streamBuildIntervalMs + 'ms',
    ];
    const distance = window.WildernessDistanceCull?.snapshot?.(); // Copyable A/B counts from the render-only non-vegetation distance culler.
    if (distance) lines.push('non-veg distance: ' + (distance.enabled ? distance.distanceTiles + ' tiles' : 'OFF')
      + ' hidden=' + distance.hidden + ' (chunk ' + distance.hiddenChunk + ', batch ' + distance.hiddenBatch
      + ', scenery ' + distance.hiddenScenery + ', instanced ' + distance.hiddenInstanced
      + ') candidates=' + distance.candidates + ' scan=' + distance.scanMs.toFixed(1) + 'ms');
    if (distance) lines.push('predictive distance: ' + (distance.predictiveEnabled ? 'ON' : 'OFF')
      + ' groups=' + (distance.predictiveGroups || 0) + ' avoided=' + (distance.predictiveSkipped || 0)
      + ' fallback=' + (distance.predictiveFallback || 0) + ' mismatches=' + (distance.predictiveMismatches || 0)
      + (distance.predictiveShadow ? ' SHADOW' : '') + (distance.predictiveFault ? ' fault=' + distance.predictiveFault : ''));
    const persisted = window.__wildernessChunkPersistenceDebug?.(); // Adds save-state coverage to the mobile status panel.
    if (persisted) {
      lines.push('saved year=' + persisted.year + ' chunks=' + persisted.chunks + ' editedTiles=' + persisted.editedTiles);
    }
    for (const zone of data.zones) {
      const center = zone.center ? zone.center.x + ',' + zone.center.z : '-';
      lines.push(
        zone.mapId + ': center=' + center +
        ' loaded=' + zone.loaded + ' queued=' + zone.queued +
        ' last=' + zone.lastBuildMs + 'ms avg=' + zone.averageBuildMs + 'ms'
      );
    }
    const tiles = window.PlayerTileEvents?.snapshot?.(); // Mobile chunk panel also shows the shared tile/area signal without DevTools.
    if (tiles) lines.push('tile events: ' + tiles.transitions + ' listeners=' + tiles.subscribers
      + ' errors=' + tiles.subscriberErrors + ' current=' + (tiles.current
        ? tiles.current.area + ':' + tiles.current.col + ',' + tiles.current.row : '-'));
    const sense = window.PerceptionMode?.isActive?.() ? window.PerceptionMode.debugSnapshot() : null; // Display stationary cache savings only while Sense is in use.
    if (sense?.landmarkCache) lines.push('sense landmarks: scans=' + sense.landmarkCache.rebuilds
      + ' reuses=' + sense.landmarkCache.reuses + ' candidates=' + sense.landmarkCache.candidates);
    return lines.join('\n');
  }

  function refreshDebugText(force) {
    const now = performance.now();
    if (!force && now - lastDebugRefreshAt < DEBUG_REFRESH_MS) return;
    lastDebugRefreshAt = now;
    const text = debugLines();
    const cullButton = document.getElementById('wildernessDistanceCullBtn'); // Mobile A/B control beside the existing wilderness grid button.
    const cullState = window.WildernessDistanceCull?.snapshot?.(); // Reuse the same authoritative state as the diagnostic line.
    if (cullButton && cullState) {
      const title = 'Distance Cull: ' + (cullState.enabled ? 'ON' : 'OFF');
      if (cullButton.textContent !== title) cullButton.textContent = title;
      if (cullButton.getAttribute('aria-pressed') !== String(cullState.enabled)) {
        cullButton.setAttribute('aria-pressed', String(cullState.enabled));
      }
    }
    const predictiveButton = document.getElementById('wildernessPredictiveCullBtn');
    if (predictiveButton && cullState) {
      const title = 'Predictive Distance: ' + (cullState.predictiveEnabled ? 'ON' : 'OFF');
      if (predictiveButton.textContent !== title) predictiveButton.textContent = title;
      if (predictiveButton.getAttribute('aria-pressed') !== String(cullState.predictiveEnabled))
        predictiveButton.setAttribute('aria-pressed', String(cullState.predictiveEnabled));
    }
    const shadowButton = document.getElementById('wildernessPredictiveShadowBtn');
    if (shadowButton && cullState) {
      const title = 'Predictive Shadow: ' + (cullState.predictiveShadow ? 'ON' : 'OFF');
      if (shadowButton.textContent !== title) shadowButton.textContent = title;
      if (shadowButton.getAttribute('aria-pressed') !== String(cullState.predictiveShadow))
        shadowButton.setAttribute('aria-pressed', String(cullState.predictiveShadow));
    }
    // Compare first: an unchanged textContent write still replaces the text node
    // and wakes every body-wide MutationObserver on this periodic refresh.
    const status = document.getElementById('wildernessChunkStatus');
    if (status && status.textContent !== text) status.textContent = text;
    const overlay = document.getElementById('wildernessChunkDebugOverlay');
    if (overlay) {
      if (overlay.textContent !== text) overlay.textContent = text;
      overlay.style.display = debugVisible ? 'block' : 'none';
    }
  }

  function toggleDebug(force = !debugVisible) {
    debugVisible = !!force;
    const overlay = ensureDebugOverlay();
    overlay.style.display = debugVisible ? 'block' : 'none';
    for (const controller of zones.values()) {
      for (const record of controller.loaded.values()) {
        updateDebugCage(record, record.cx === controller.centerCx && record.cz === controller.centerCz);
      }
    }
    const button = document.getElementById('wildernessChunkDebugBtn');
    if (button) button.textContent = debugVisible ? 'Hide Chunk Grid' : 'Show Chunk Grid';
    refreshDebugText(true);
    return debugVisible;
  }

  function wireDebugUi() {
    const button = document.getElementById('wildernessChunkDebugBtn');
    if (button && !button.dataset.wildernessChunksBound) {
      button.dataset.wildernessChunksBound = 'true';
      button.addEventListener('click', () => toggleDebug());
    }
    const cullButton = document.getElementById('wildernessDistanceCullBtn'); // Touch-friendly way to compare wilderness draw performance without DevTools.
    if (cullButton && !cullButton.dataset.wildernessCullBound) {
      cullButton.dataset.wildernessCullBound = 'true';
      cullButton.addEventListener('click', () => {
        const culler = window.WildernessDistanceCull;
        if (!culler?.setEnabled || !culler.snapshot) return;
        const enabled = culler.setEnabled(culler.snapshot().enabled === false);
        window.__farmLog?.('Non-vegetation distance culling ' + (enabled ? 'enabled' : 'disabled'), 'info', 'performance');
        refreshDebugText(true);
      });
    }
    const predictiveButton = document.getElementById('wildernessPredictiveCullBtn');
    if (predictiveButton && !predictiveButton.dataset.wildernessPredictiveBound) {
      predictiveButton.dataset.wildernessPredictiveBound = 'true';
      predictiveButton.addEventListener('click', () => {
        const culler = window.WildernessDistanceCull;
        if (!culler?.setPredictiveEnabled || !culler.predictiveEnabled) return;
        const next = !culler.predictiveEnabled();
        if (!next) culler.setPredictiveShadowEnabled?.(false);
        culler.setPredictiveEnabled(next);
        refreshDebugText(true);
      });
    }
    const shadowButton = document.getElementById('wildernessPredictiveShadowBtn');
    if (shadowButton && !shadowButton.dataset.wildernessShadowBound) {
      shadowButton.dataset.wildernessShadowBound = 'true';
      shadowButton.addEventListener('click', () => {
        const culler = window.WildernessDistanceCull;
        if (!culler?.setPredictiveShadowEnabled || !culler.snapshot) return;
        const next = !culler.snapshot().predictiveShadow;
        if (next && !culler.predictiveEnabled()) culler.setPredictiveEnabled(true);
        culler.setPredictiveShadowEnabled(next);
        refreshDebugText(true);
      });
    }
    const auditButton = document.getElementById('wildernessChunkAuditBtn'); // Used to expose the residency scan on mobile without DevTools.
    if (auditButton && !auditButton.dataset.wildernessChunkAuditBound) {
      auditButton.dataset.wildernessChunkAuditBound = 'true';
      auditButton.addEventListener('click', () => auditResidency());
    }
    refreshDebugText(true);
  }

  window.WildernessChunks = {
    init,
    createZone,
    destroyZone,
    primeZone,
    pinCinematicRegion,
    rebuildZone,
    attachObject,
    update,
    snapshot,
    residencyVersion: () => residencyVersion,
    toggleDebug,
    auditResidency,
    formatResidencyAudit,
    constants: Object.freeze({
      CHUNK_TILES,
      IMMEDIATE_RADIUS,
      LOAD_RADIUS,
      UNLOAD_RADIUS,
      STREAM_BUILD_INTERVAL_S,
      LOW_MEMORY_STREAMING,
      INACTIVE_UNLOAD_DELAY_S,
    }),
  };
  window.__wildernessChunksDebug = snapshot;
})();
