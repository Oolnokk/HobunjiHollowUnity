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
  let lungePriorityEnabled = true; // Device-local switch for ordering existing paced requests.
  const lungePath = { x: 0, z: 0, endX: 0, endZ: 0 }; // Synchronous active-view scratch.
  const RESIDENCY_MODES = ['streamed', 'prebuilt', 'gpu', 'full', 'adaptive']; // Developer-only, applied during the next covered wilderness entry.
  const RESIDENCY_MAX_MS = 5 * 60 * 1000; // Per-map covered preparation cap; fall back only on failure or timeout.
  const RESIDENCY_CPU_MIB = LOW_MEMORY_STREAMING ? 384 : 768; // Desktop-first experiment; low-memory devices retain a smaller guard.
  const FULL_WORLD_CPU_BYTES = (LOW_MEMORY_STREAMING ? 384 : 1536) * 1024 * 1024; // Aggregate unique chunk-buffer estimate, separate from per-map and texture budgets.
  const RESIDENCY_CPU_BYTES = RESIDENCY_CPU_MIB * 1024 * 1024; // Unique chunk buffer storage estimate, not total process/VRAM.
  const RESIDENCY_PREFERENCE_KEY = 'hobunjiWildernessResidencyV2'; // Records explicit selections under the new adaptive-default policy.
  const DEFAULT_RESIDENCY = LOW_MEMORY_STREAMING ? 'streamed' : 'adaptive'; // Desktop prepares a playable neighborhood, not the whole world.
  const ADAPTIVE_TERRAIN_BUDGET_MS = 1; // Shared soft deadline for staged terrain construction and retirement during gameplay.
  let requestedResidency = DEFAULT_RESIDENCY;
  try {
    const explicit = localStorage.getItem(RESIDENCY_PREFERENCE_KEY);
    const legacy = localStorage.getItem('hobunjiWildernessResidency');
    if (RESIDENCY_MODES.includes(explicit)) requestedResidency = explicit;
    else if (legacy !== 'streamed' && RESIDENCY_MODES.includes(legacy)) requestedResidency = legacy;
    // Legacy streamed was the old default and cannot be distinguished from an old explicit selection.
    // Treat it as unset; only a new explicit choice overrides the adaptive default.
  } catch (_) {}
  // Launch-link override wins over the stored preference for this page only.
  try {
    const mode = new URLSearchParams(window.location.search).get('residency');
    if (RESIDENCY_MODES.includes(mode)) requestedResidency = mode;
  } catch (_) {}
  let lastPreparation = null; // Mobile-visible completed/failed experiment, retained across area exits.
  let lastResidencyAudit = null; // Stores the latest button-driven orphan/out-of-radius chunk scan for mobile copy/reporting.

  function init(injectedDeps) {
    deps = injectedDeps;
    wireDebugUi();
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function comesFirst(a,b) {
    return !b || a.distance < b.distance ||
      (a.distance === b.distance && (a.cz < b.cz || (a.cz === b.cz && a.cx < b.cx)));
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
      this.residencyMode = 'streamed'; // Effective mode for this visit, never a global pin of cached scenes.
      this.preparation = null; // Generation-scoped covered preparation.
      this.staged = null; // At most one in-progress staged build: { key, cx, cz, bounds, group, ctx, iterator, startedAt, workMs, steps }.
      this.stagedCancels = 0;
      this.lastStageCancelReason = null; // Distinguish movement from terrain edits in mobile diagnostics.
      this.lungePrioritizedBuilds = 0; // Counts changed build selections, not extra requests.
      this.centerChanges = 0; // Count actual chunk crossings, not per-frame motion.
      this.queueDrops = 0; // Obsolete requests discarded before they allocate.
      this.rebuildBatches = 0; // Distinguish explicit invalidations from streaming loads.
      this.lastRebuild = null; // Bounded evidence of the most recent explicit invalidation.
      this.failedUntil = new Map(); // Backs off failed allocations instead of retrying/logging every frame.
      this.disposeChunk = config.disposeChunk || (record => disposeTaggedChunkObjects(record.group));
      this.disposeChunkStages = typeof config.disposeChunkStages==='function'?config.disposeChunkStages:null;
      this.retiring=[]; // Detached groups awaiting bounded resource disposal; no longer resident or collidable.
      this.lastStage=null;this.maxStageMs=0;this.lastRetireMs=0;this.lastRetire=null;this.lastIntegration=null;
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
      if (existing) existing.distance = distance; // Always reflect the NEW center, including when the player moved farther away.
      else this.queue.set(key, { key, cx, cz, distance });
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
      bumpResidency(this.scene);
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
      bumpResidency(this.scene);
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
      const ctx = { mapId: this.mapId, key, cx, cz, bounds, group, payload: null, forceSynchronous: false }; // Stages must bypass async work when a current chunk is promoted.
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
      const forceSynchronous = budgetMs === Infinity; // The current-chunk load path cannot await a browser task or GPU error scope.
      staged.ctx.forceSynchronous = forceSynchronous;
      try {
        for (;;) {
          const stepStart = performance.now();
          const result = staged.iterator.next();
          const stepEnd=performance.now(),stepMs=stepEnd-stepStart;
          staged.workMs += stepMs;
          staged.steps++;
          const nextFrame = !result.done && result.value?.nextFrame === true; // Explicit scheduler boundary; ordinary string checkpoints still share the CPU budget.
          const checkpoint = typeof result.value==='string'?result.value:result.done?'build complete':nextFrame&&typeof result.value.checkpoint==='string'?result.value.checkpoint:'feature boundary';
          this.lastStage={checkpoint,ms:stepMs,key:staged.key,startMs:stepStart,endMs:stepEnd};
          this.maxStageMs=Math.max(this.maxStageMs,stepMs);
          if (result.done) {
            this.staged = null;
            const record=this.finishLoad(staged.key, staged.cx, staged.cz, staged.bounds, staged.group, result.value || staged.ctx.payload, staged.workMs);
            const endMs=performance.now();this.lastIntegration={key:staged.key,startMs:stepEnd,endMs,ms:endMs-stepEnd};
            return record;
          }
          if (nextFrame) {
            if (forceSynchronous) throw new Error('Chunk stage must bypass next-frame waits during synchronous completion');
            return null; // Do not spin on an unresolved asynchronous result within this frame's remaining budget.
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
    cancelStaged(reason = 'explicit', deferRetire=false) {
      const staged = this.staged;
      if (!staged) return false;
      this.staged = null;
      try { staged.iterator.return?.(); } catch (_) {}
      const record = { key: staged.key, cx: staged.cx, cz: staged.cz, bounds: staged.bounds, group: staged.group, payload: staged.ctx.payload || {}, debugCage: null };
      try { this.onChunkUnloaded?.(record); } catch (error) { console.error('[wilderness-chunks] staged cancel detach failed ' + staged.key, error); }
      this.retireRecord(record,deferRetire);
      bumpResidency(this.scene); // Cancelling a partially built chunk changes scene residency.
      this.stagedCancels++;
      this.lastStageCancelReason = reason;
      return true;
    }

    retireRecord(record,deferRetire){
      if(deferRetire&&this.disposeChunkStages){
        this.scene.remove(record.group); // Logical retirement is immediate, disposal is paced.
        this.retiring.push({record,iterator:this.disposeChunkStages(record)});
      }else{
        this.disposeChunk(record);
        this.scene.remove(record.group);
        record.group.clear?.();
      }
    }

    stepRetiring(budgetMs){
      if(!this.retiring.length)return 0;
      const start=performance.now();
      do{
        const job=this.retiring[0];
        try{if(!job.iterator.next().done)continue;}
        catch(error){console.error('[wilderness-chunks] retirement failed',error);}
        job.record.group.clear?.();this.retiring.shift();
      }while(this.retiring.length&&performance.now()-start<budgetMs);
      const endMs=performance.now();this.lastRetire={startMs:start,endMs,ms:endMs-start};
      return this.lastRetireMs=endMs-start;
    }

    unload(key,deferRetire=false) {
      const record = this.loaded.get(key);
      if (!record) return false;
      this.onChunkUnloaded?.(record);
      this.retireRecord(record,deferRetire);
      this.loaded.delete(key);
      bumpResidency(this.scene);
      this.unloads++;
      return true;
    }

    unloadOutside(centerCx, centerCz, deferRetire=false) {
      if (this.residencyMode !== 'streamed') return; // Resident chunks are retained while this zone is active.
      // Map iteration is safe to delete the current entry from mid-loop (per
      // spec, only entries not yet visited could be affected, and unload()
      // only ever removes the key currently being visited), so this no
      // longer needs to spread either Map into a throwaway array first —
      // this runs on chunk-boundary crossings. That holds only while the
      // onChunkUnloaded callback unload()
      // invokes does not itself add to or remove from this.loaded; a consumer
      // that ever needs to must take a snapshot here instead.
      for (const [key, record] of this.loaded) {
        if (chebyshev(record.cx, record.cz, centerCx, centerCz) > UNLOAD_RADIUS) this.unload(key,deferRetire);
      }
      for (const [key, request] of this.queue) {
        if (chebyshev(request.cx, request.cz, centerCx, centerCz) > LOAD_RADIUS) { this.queue.delete(key); this.queueDrops++; }
      }
      if (this.staged && chebyshev(this.staged.cx, this.staged.cz, centerCx, centerCz) > LOAD_RADIUS) this.cancelStaged('moved-out-of-range',deferRetire);
    }

    unloadAll(deferRetire=false) {
      if(!deferRetire)this.stepRetiring(Infinity); // Explicit scene destruction must leave no orphaned resources.
      this.cancelStaged('explicit',deferRetire);
      this.preparation?.gpuIterator?.return?.();
      this.residencyMode = 'streamed'; this.preparation = null;
      this.queue.clear();
      this.failedUntil.clear();
      for (const key of [...this.loaded.keys()]) this.unload(key,deferRetire);
      this.centerCx = null;
      this.centerCz = null;
      this.streamCooldownSeconds = 0;
    }

    setCenter(col, row, deferRetire=false) {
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
      this.centerChanges++;
      if (this.residencyMode !== 'streamed') { // No all-map queue scans or debug cage scans in the normal movement hot path.
        if (debugVisible) for (const record of this.loaded.values()) updateDebugCage(record, record.cx === centerCx && record.cz === centerCz);
        return;
      }
      this.unloadOutside(centerCx, centerCz, deferRetire); // Drop stale jobs before adding the destination neighborhood.
      this.enqueueNeighborhood(centerCx, centerCz);
      for (const record of this.loaded.values()) {
        updateDebugCage(record, record.cx === centerCx && record.cz === centerCz);
      }
    }

    prime(col, row) {
      this.stepRetiring(Infinity); // Loading-screen/explicit arrival must not carry a retirement backlog into a replacement build.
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

    updateActive(col, row, dt = 0, actor = null, tileSize = 0, terrainDeadline = null) {
      this.inactiveSeconds = 0;
      if(this.preparation?.status==='preparing')abandonPreparation(this,'loading cover ended');
      if(this.residencyMode!=='streamed'&&this.failedUntil.size){ // A failed gameplay edit cannot leave a permanent hole in resident terrain.
        this.residencyMode='streamed';this.preparation=null;
        this.setCenter(col,row,true);this.unloadOutside(this.centerCx,this.centerCz,true);this.enqueueNeighborhood(this.centerCx,this.centerCz);
        window.__farmLog?.('[wilderness residency] terrain edit failed; returned to streaming','warn','chunks');
      }
      const start=performance.now();
      this.setCenter(col, row, true);
      const elapsed = Math.max(0, Number(dt) || 0); // Used to count down the low-memory allocation interval without tying it to frame rate.
      this.streamCooldownSeconds = Math.max(0, this.streamCooldownSeconds - elapsed);
      if(!this.retiring.length&&!this.staged&&!this.queue.size)return;
      const deadline=terrainDeadline ?? (start+STAGED_BUILD_FRAME_BUDGET_MS); // Both build and retire draw from the same deadline.
      let budget=deadline-performance.now();
      const currentKey=chunkKey(this.centerCx,this.centerCz);
      const needsCurrent=!this.loaded.has(currentKey)&&(this.staged?.key===currentKey||this.queue.has(currentKey)); // Arrival terrain takes precedence over disposal backlog.
      if(needsCurrent&&this.staged&&this.staged.key!==currentKey){
        const old=this.staged; // A background GPU wait must not hold up a newly entered chunk.
        this.cancelStaged('current-chunk-priority',true);
        const distance=chebyshev(old.cx,old.cz,this.centerCx,this.centerCz);
        if(this.residencyMode!=='streamed'||distance<=LOAD_RADIUS)this.enqueue(old.cx,old.cz,distance);
      }
      if(terrainDeadline!==null&&budget<=0&&!needsCurrent)return; // Never start optional work after the shared allowance is exhausted.
      if(this.retiring.length&&!needsCurrent){
        if(budget>0)this.stepRetiring(budget);
        budget=deadline-performance.now();
        if(this.retiring.length||budget<=0)return;
      }
      if(this.disposeChunkStages&&budget<=0)return;
      if (this.staged) {
        // A paced build is mid-flight: keep advancing it; the next queued chunk
        // starts only once it has finished.
        if (this.stepStaged(Math.max(0,budget))) this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
        return;
      }
      if (!this.queue.size) return; // Steady state once the neighborhood is fully streamed in — skip the array copy/sort below entirely.
      if (this.streamCooldownSeconds > 0&&!needsCurrent) return; // A missing current chunk must not wait behind the low-memory cooldown.
      // Only one build is allowed per update. Select nearest directly instead
      // of allocating and sorting a queue on every streaming frame.
      let next = null; // The best request at the CURRENT center, stable tie order.
      let pathNext = null, pathEntry = Infinity; // Earliest already-queued chunk intersecting the committed route.
      const motion = window.PlayerAirMotionConfig;
      const hasPath = lungePriorityEnabled && actor?.lunging && motion?.remainingLungePath?.(actor,tileSize,lungePath)
        && typeof motion.segmentBoxEntry === 'function';
      for (const request of this.queue.values()) {
        if (comesFirst(request,next)) next = request;
        if (!hasPath || request.distance === 0) continue;
        const x = request.cx * CHUNK_TILES, z = request.cz * CHUNK_TILES; // Existing chunk's tile-space slab.
        const entry = motion.segmentBoxEntry(lungePath,x,z,x+CHUNK_TILES,z+CHUNK_TILES);
        if (Number.isFinite(entry) && (entry < pathEntry || (entry === pathEntry && comesFirst(request,pathNext)))) {
          pathNext = request; pathEntry = entry;
        }
      }
      if (!next) return;
      // The current chunk always wins. No new residency or build-budget requests.
      if (next.distance !== 0 && pathNext && pathNext !== next) {
        next = pathNext;
        this.lungePrioritizedBuilds++;
      }
      if (this.buildChunkStages) {
        this.beginStaged(next.cx, next.cz);
        budget=deadline-performance.now();
        if((this.disposeChunkStages||terrainDeadline!==null&&!needsCurrent)&&budget<=0)return;
        if (this.stepStaged(Math.max(0,budget))) this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
        return;
      }
      if(terrainDeadline!==null&&budget<=0&&!needsCurrent)return; // Unstaged compatibility builders may overrun, but must still make progress.
      this.load(next.cx, next.cz);
      this.streamCooldownSeconds = STREAM_BUILD_INTERVAL_S;
    }

    updateInactive(dt, terrainDeadline = null) {
      if (requestedResidency==='full' && this.residencyMode==='full' && this.preparation?.status==='ready') return; // Initial world preload retains inactive chunks without ticking them.
      const start=performance.now();
      if(this.preparation?.status==='preparing')abandonPreparation(this,'area left');
      this.inactiveSeconds += Math.max(0, Number(dt) || 0);
      if (this.inactiveSeconds >= INACTIVE_UNLOAD_DELAY_S && (this.loaded.size || this.staged || this.queue.size)) this.unloadAll(!!this.disposeChunkStages);
      const budget=(terrainDeadline ?? (start+STAGED_BUILD_FRAME_BUDGET_MS))-performance.now();
      if(this.retiring.length&&budget>0)this.stepRetiring(budget);
    }

    rebuild(col = null, row = null, reason = 'terrain-edit') {
      return this.rebuildTiles(Number.isFinite(col) && Number.isFinite(row) ? [{ col, row }] : null, reason);
    }

    rebuildTiles(tiles, reason = 'terrain-edit') {
      // Union affected seams once for a batch of edits (e.g. moving a den).
      // Only a matching partial build contains stale terrain.
      const affected = tiles === null ? null : new Set(); // Null is the explicit full-zone invalidation.
      const oldHalo = new Set(); // Unique former 3x3 candidates for diagnostics.
      for (const tile of tiles || []) {
        const col = tile?.col, row = tile?.row;
        if (!Number.isFinite(col) || !Number.isFinite(row)) continue;
        const cx = tileToChunk(col), cz = tileToChunk(row);
        const localCol = col - cx * CHUNK_TILES, localRow = row - cz * CHUNK_TILES;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const key = chunkKey(cx + dx, cz + dz);
          if (this.loaded.has(key)) oldHalo.add(key);
          if (dx < 0 && localCol >= EDIT_SEAM_MARGIN_TILES) continue;
          if (dx > 0 && localCol < CHUNK_TILES - EDIT_SEAM_MARGIN_TILES) continue;
          if (dz < 0 && localRow >= EDIT_SEAM_MARGIN_TILES) continue;
          if (dz > 0 && localRow < CHUNK_TILES - EDIT_SEAM_MARGIN_TILES) continue;
          affected.add(key);
        }
      }
      const keys = [...this.loaded.keys()].filter(key => affected === null || affected.has(key));
      if (affected !== null) this.neighborRebuildsAvoided += oldHalo.size - keys.length;
      const staged = this.staged;
      if (staged && (affected === null || affected.has(staged.key))) {
        const distance = chebyshev(staged.cx, staged.cz, this.centerCx, this.centerCz);
        this.cancelStaged('terrain-edit');
        if (this.centerCx != null && (this.residencyMode !== 'streamed' || distance <= LOAD_RADIUS)) this.enqueue(staged.cx, staged.cz, distance);
      }
      this.rebuildBatches++;
      this.lastRebuild = { reason: String(reason).slice(0, 80), full: affected === null, edits: tiles?.length ?? null, chunks: keys.length, atMs: performance.now() };
      if (!keys.length) return 0;
      const coords = keys.map(parseChunkKey);
      for (const key of keys) this.unload(key);
      coords.sort((a, b) =>
        chebyshev(a.cx, a.cz, this.centerCx, this.centerCz) -
        chebyshev(b.cx, b.cz, this.centerCx, this.centerCz)
      );
      // Keep explicit desktop edits atomic as before: removing every affected
      // chunk then pacing replacements exposes holes and stale collision cover.
      // Only the existing low-memory mode accepts that residency trade-off.
      if (LOW_MEMORY_STREAMING && this.residencyMode === 'streamed') {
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
      bumpResidency(this.scene); // New tile-owned geometry must become discoverable on the next eligible scan.
      return true;
    }

    snapshot() {
      return {
        mapId: this.mapId,
        chunkTiles: CHUNK_TILES,
        center: this.centerCx == null ? null : { x: this.centerCx, z: this.centerCz },
        loaded: this.loaded.size,
        residencyMode: this.residencyMode, totalChunks: (this.maxCx+1)*(this.maxCz+1),
        preparation: preparationSummary(this.preparation),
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
        pendingRetirements:this.retiring.length,lastRetireMs:this.lastRetireMs,lastRetire:this.lastRetire?{...this.lastRetire}:null,lastIntegration:this.lastIntegration?{...this.lastIntegration}:null,lastStage:this.lastStage?{...this.lastStage}:null,maxStageMs:this.maxStageMs,
        stagedCancels: this.stagedCancels,
        lastStageCancelReason: this.lastStageCancelReason,
        centerChanges: this.centerChanges,
        lungePrioritizedBuilds: this.lungePrioritizedBuilds,
        queueDrops: this.queueDrops,
        rebuildBatches: this.rebuildBatches,
        lastRebuild: this.lastRebuild ? { ...this.lastRebuild } : null,
        failedChunks: this.failedUntil.size,
        stagedFrameBudgetMs: this.buildChunkStages ? STAGED_BUILD_FRAME_BUDGET_MS : null,
      };
    }
  }

  function preparationSummary(job) {
    if (!job) return null;
    return { mapId:job.mapId, generation:job.generation, mode:job.mode, status:job.status, reason:job.reason||null,
      loaded:job.loaded, total:job.total, geometryBytes:job.bytes, geometryBudgetBytes:RESIDENCY_CPU_BYTES, gpuGeometryCount:job.gpuDone, gpuGeometryTotal:job.gpuTotal,
      gpuSkipped:job.gpuSkipped, elapsedMs:Math.round((job.endedAt ?? performance.now())-job.startedAt) };
  }
  function setResidencyMode(mode) {
    if (!RESIDENCY_MODES.includes(mode)) return requestedResidency;
    requestedResidency=mode;
    try { localStorage.setItem(RESIDENCY_PREFERENCE_KEY,mode); } catch (_) {}
    refreshDebugText(true);
    return mode;
  }
  function countChunkBuffers(record, job) {
    if (job.measured.has(record)) return;
    job.measured.add(record);
    record.group.traverse(object=>{
      if (object.userData?.wildernessChunkDebug) return;
      const geometry=object.geometry;
      if(geometry && object.userData?.wildernessChunkOwnsGeometry)job.warmGeometries.add(geometry); // Only stable chunk-owned buffers; render proxies may be replaced between frames.
      if (geometry && !job.geometries.has(geometry)) {
        job.geometries.add(geometry);
        for (const attr of [geometry.index,...Object.values(geometry.attributes||{}),...Object.values(geometry.morphAttributes||{}).flat()]) {
          const array=attr?.data?.array||attr?.array;
          const buffer=array?.buffer;
          if (buffer&&!job.buffers.has(buffer)) { job.buffers.add(buffer);job.bytes+=buffer.byteLength; }
        }
      }
      for (const attr of [object.instanceMatrix,object.instanceColor]) {
        const buffer=attr?.array?.buffer;
        if (buffer&&!job.buffers.has(buffer)) {job.buffers.add(buffer);job.bytes+=buffer.byteLength;}
      }
    });
  }
  function abandonPreparation(controller, reason) {
    const job=controller.preparation;
    if (!job || job.status!=='preparing') return;
    job.status='fallback';job.reason=reason;job.endedAt=performance.now();
    lastPreparation=preparationSummary(job);
    job.gpuIterator?.return?.();job.gpuIterator=null;job.geometries.clear();job.warmGeometries.clear();
    controller.residencyMode='streamed'; // Keep the terminal generation record to prevent restart after another area's fallback.
    controller.cancelStaged('residency-fallback',true);
    controller.unloadOutside(controller.centerCx,controller.centerCz,true);
    controller.enqueueNeighborhood(controller.centerCx,controller.centerCz);
    window.__farmLog?.('[wilderness residency] '+reason+'; returned to streaming','warn','chunks');
  }
  // Only called by the covered frame driver, never by ordinary simulation.
  function prepareArrival(mapId,generation,col,row,renderer) {
    const controller=zones.get(mapId);
    if(!controller || !generation || cinematicRegions.has(mapId)) return true;
    if(!Number.isFinite(col)||!Number.isFinite(row))return false; // Do not derive invalid chunk keys from an unfinished destination.
    let job=controller.preparation;
    if(requestedResidency==='full' && isFullyResident(mapId)) return true; // A later visit reuses the boot-built map without another geometry scan.
    if(!job || job.generation!==generation){
      if(job?.status==='preparing')abandonPreparation(controller,'superseded');
      if(requestedResidency==='streamed'){
        if(controller.residencyMode==='streamed')return true; // Preserve baseline arrival and avoid repeated full scans.
        controller.residencyMode='streamed';controller.preparation=null;
        controller.setCenter(col,row,true);controller.unloadOutside(controller.centerCx,controller.centerCz,true);
        controller.enqueueNeighborhood(controller.centerCx,controller.centerCz);
        return true;
      }
      // Do not accumulate two fully resident wilderness maps during a long
      // loading pause. Retire old chunks through the existing ownership path.
      for(const other of zones.values())if(other!==controller&&other.residencyMode!=='streamed'&&requestedResidency!=='full'){
        if(other.preparation?.status==='preparing')abandonPreparation(other,'area replaced');
        other.unloadAll(true);
      }
      const adaptive=requestedResidency==='adaptive'; // Covered local-neighborhood preparation uses the ordinary streamed lifetime.
      controller.residencyMode=adaptive?'streamed':requestedResidency;
      controller.setCenter(col,row);
      if(adaptive)controller.unloadOutside(controller.centerCx,controller.centerCz,true);
      const requiredKeys=adaptive?new Set():null; // Only the arrival neighborhood gates Adaptive; retained outlying chunks do not satisfy it.
      if(requiredKeys)for(let dz=-LOAD_RADIUS;dz<=LOAD_RADIUS;dz++)for(let dx=-LOAD_RADIUS;dx<=LOAD_RADIUS;dx++){
        const cx=controller.centerCx+dx,cz=controller.centerCz+dz;
        if(controller.validChunk(cx,cz))requiredKeys.add(chunkKey(cx,cz));
      }
      const loaded=requiredKeys?[...requiredKeys].filter(key=>controller.loaded.has(key)).length:controller.loaded.size;
      job=controller.preparation={mapId,generation,mode:requestedResidency,status:'preparing',startedAt:performance.now(),
        requiredKeys,total:requiredKeys?requiredKeys.size:(controller.maxCx+1)*(controller.maxCz+1),loaded,bytes:0, measuredVersion:-1,gpuVersion:-1,
        buffers:new WeakSet(),measured:new WeakSet(),geometries:new Set(),warmGeometries:new Set(),gpuDone:0,gpuTotal:0,gpuSkipped:0,gpuIterator:null};
      if(requiredKeys)controller.enqueueNeighborhood(controller.centerCx,controller.centerCz);
      else for(let cz=0;cz<=controller.maxCz;cz++)for(let cx=0;cx<=controller.maxCx;cx++)
        controller.enqueue(cx,cz,chebyshev(cx,cz,controller.centerCx,controller.centerCz));
    }
    if(job.status!=='preparing'){
      if(job.status==='fallback'&&controller.retiring.length){controller.stepRetiring(8);return controller.retiring.length===0;}
      return true;
    }
    try{
      if(performance.now()-job.startedAt>=RESIDENCY_MAX_MS)throw Error('preparation time limit');
      if(controller.failedUntil.size)throw Error('chunk build failed');
      const start=performance.now();
      for(const other of zones.values())if(other!==controller&&other.retiring.length){
        other.stepRetiring(8); // Finish prior resident-map disposal before allocating more geometry.
        return false;
      }
      if(controller.retiring.length){controller.stepRetiring(8);return false;}
      const version=sceneResidencyVersions.get(controller.scene)||0;
      if(job.gpuIterator&&job.gpuVersion!==version)throw Error('geometry changed during GPU warmup');
      if(job.measuredVersion!==version){
        for(const record of controller.loaded.values())countChunkBuffers(record,job);
        job.measuredVersion=version;
      }
      if(job.bytes>RESIDENCY_CPU_BYTES)throw Error('geometry memory estimate exceeded '+RESIDENCY_CPU_MIB+' MiB');
      if(job.mode==='full' && job.bytes + [...zones.values()].reduce((sum,other)=>sum+(other!==controller&&other.residencyMode==='full'&&other.preparation?.status==='ready'?other.preparation.bytes:0),0)>FULL_WORLD_CPU_BYTES) throw Error('aggregate full-world geometry budget exceeded');
      const requiredLoaded=()=>job.requiredKeys?[...job.requiredKeys].filter(key=>controller.loaded.has(key)).length:controller.loaded.size; // Called only by covered preparation.
      if(requiredLoaded()<job.total){
        if(!controller.staged){
          let next=null;
          for(const request of controller.queue.values())if(comesFirst(request,next))next=request;
          if(!next)throw Error('missing chunk request');
          if(controller.buildChunkStages)controller.beginStaged(next.cx,next.cz);
          else controller.load(next.cx,next.cz);
        }
        if(controller.staged)controller.stepStaged(Math.max(0,12-(performance.now()-start)));
        job.loaded=requiredLoaded();
        return false;
      }
      job.loaded=requiredLoaded();
      if(job.mode==='gpu'){
        if(!job.gpuIterator){
          const warm=window.HobunjiRenderer?.warmStaticGeometry;
          if(!warm)throw Error('GPU warmup unavailable');
          // Include static prop batch geometry already published by the normal renderer.
          for(const root of controller.scene.children||[])if(root.userData?.hobunjiZonePropBatchHolder)countChunkBuffers({group:root},job);
          if(job.bytes>RESIDENCY_CPU_BYTES)throw Error('geometry memory estimate exceeded '+RESIDENCY_CPU_MIB+' MiB');
          job.gpuTotal=job.geometries.size;
          job.gpuSkipped=job.gpuTotal-job.warmGeometries.size; // Shared geometry and mutable render proxies retain normal renderer ownership.
          job.gpuVersion=version;
          job.gpuIterator=warm(renderer,job.warmGeometries,job.geometries);
        }
        const result=job.gpuIterator.next();
        if(!result.done){
          for(const outcome of result.value||[]){if(outcome==='skipped')job.gpuSkipped++;else if(outcome==='uploaded')job.gpuDone++;}
          return false;
        }
      }
      job.status=job.gpuSkipped?'partial':'ready';job.reason=job.gpuSkipped?'some attributes use ordinary first draw':null;job.endedAt=performance.now();lastPreparation=preparationSummary(job);
      // Drop measurement references; scene and chunk controller remain the sole geometry owners.
      job.geometries.clear();job.warmGeometries.clear();job.gpuIterator=null;
      return true;
    }catch(error){
      const reason=String(error.message||error);
      if(job.mode==='gpu'&&controller.loaded.size===job.total&&job.bytes<=RESIDENCY_CPU_BYTES){
        job.gpuIterator?.return?.();job.gpuIterator=null;job.geometries.clear();job.warmGeometries.clear();
        job.status='partial';job.reason=reason;job.endedAt=performance.now();controller.residencyMode='prebuilt';
        lastPreparation=preparationSummary(job);
        window.__farmLog?.('[wilderness residency] GPU warmup incomplete: '+reason+'; retaining prebuilt chunks','warn','chunks');
      }else abandonPreparation(controller,reason);
      return true;
    }
  }
  function arrivalStatus(mapId,generation) {
    const job=zones.get(mapId)?.preparation;
    if(job?.generation===generation)return preparationSummary(job);
    if(requestedResidency==='full' && isFullyResident(mapId))return {...preparationSummary(job),generation};
    if(lastPreparation?.mapId===mapId&&lastPreparation.generation===generation)return {...lastPreparation};
    return null;
  }
  function cancelArrival(mapId,generation,reason) {
    const c=zones.get(mapId);if(c?.preparation?.generation===generation)abandonPreparation(c,reason);
  }
  function cancelGeneration(generation,reason){
    for(const c of zones.values())if(c.preparation?.generation===generation)abandonPreparation(c,reason);
  }
  function isFullyResident(mapId){const c=zones.get(mapId);return requestedResidency==='full'&&c?.residencyMode==='full'&&c.preparation?.status==='ready'&&c.loaded.size===c.preparation.total&&!c.failedUntil.size;}
  function isFullMode(){return requestedResidency==='full';}
  function getResidencyMode(){return requestedResidency;} // Cheap diagnostic read; no per-zone snapshots.
  function wantsFullArrival(mapId){return requestedResidency!=='streamed'&&zones.has(mapId)&&!cinematicRegions.has(mapId);}
  function gpuWarmupActive(mapId,generation){const job=zones.get(mapId)?.preparation;return job?.generation===generation&&job.status==='preparing'&&!!job.gpuIterator;}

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
    if(controller.preparation?.status==='preparing')abandonPreparation(controller,'cinematic region');
    controller.residencyMode='streamed';controller.preparation=null;
    controller.stepRetiring(Infinity);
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

  function rebuildZone(mapId, col = null, row = null, reason = 'terrain-edit') {
    return zones.get(mapId)?.rebuild(col, row, reason) || 0;
  }

  function rebuildZoneTiles(mapId, tiles, reason = 'terrain-edit-batch') {
    if (!Array.isArray(tiles)) return 0; // A malformed batch must never trigger a full-zone rebuild.
    return zones.get(mapId)?.rebuildTiles(tiles, reason) || 0;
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
    const terrainDeadline=requestedResidency==='adaptive'?performance.now()+ADAPTIVE_TERRAIN_BUDGET_MS:null; // Active terrain first; inactive disposal uses only remaining time.
    if(active&&player){
      const region=cinematicRegions.get(active.mapId);
      if(region||!validPlayerPosition)active.inactiveSeconds=0;
      else active.updateActive(player.x/deps.TILE,player.y/deps.TILE,dt,player,deps.TILE,terrainDeadline);
    }
    for(const controller of zones.values())if(controller!==active||!player)controller.updateInactive(dt,terrainDeadline);
    refreshDebugText(false);
  }

  let residencyVersion = 0; // Preserve the public global revision for existing consumers.
  const sceneResidencyVersions=new WeakMap(); // Only the changed scene invalidates its cull candidates.
  function bumpResidency(scene){residencyVersion++;sceneResidencyVersions.set(scene,(sceneResidencyVersions.get(scene)||0)+1);}

  function snapshot() {
    return {
      chunkTiles: CHUNK_TILES,
      loadRadius: LOAD_RADIUS,
      unloadRadius: UNLOAD_RADIUS,
      lowMemoryStreaming: LOW_MEMORY_STREAMING,
      streamBuildIntervalMs: Math.round(STREAM_BUILD_INTERVAL_S * 1000),
      debugVisible,
      requestedResidency,lastPreparation,adaptiveTerrainBudgetMs:ADAPTIVE_TERRAIN_BUDGET_MS,
      lungePriorityEnabled,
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
      const expectedGroups = new Set([...controller.loaded.values()].map(record => record.group));
      if(controller.staged?.group)expectedGroups.add(controller.staged.group); // Used to distinguish registered groups from leaked scene groups.
      if(controller.staged)expectedGroups.add(controller.staged.group); // The staged group is intentionally attached before registry publication.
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
      if(controller.staged&&controller.staged.group.parent!==controller.scene)detachedRecords.push(controller.staged);
      const outOfRadius = controller.centerCx == null || controller.residencyMode !== 'streamed' ? [] : [...controller.loaded.values()].filter(record =>
        chebyshev(record.cx, record.cz, controller.centerCx, controller.centerCz) > UNLOAD_RADIUS
      );
      const queuedOutOfRadius = controller.centerCx == null || controller.residencyMode !== 'streamed' ? [] : [...controller.queue.values()].filter(request =>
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
        registered: controller.loaded.size, stagedKey: controller.staged?.key||null, sceneGroups: sceneGroups.length,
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
      lines.push(`${zone.mapId}${zone.active ? '*' : ''}: center=${zone.center || '-'} registry=${zone.registered} staged=${zone.stagedKey||'-'} scene=${zone.sceneGroups} inactive=${zone.inactiveSeconds}s objects=[${objectSummary || 'none'}]`);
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
    lines.push('next entry: '+data.requestedResidency+'; adaptive terrain budget='+data.adaptiveTerrainBudgetMs+'ms; last: '+JSON.stringify(data.lastPreparation));
    const activePrep=data.zones.find(z=>z.mapId===data.activeArea)?.preparation;
    if(activePrep)lines.push('preparation: '+JSON.stringify(activePrep));
    const distance = window.WildernessDistanceCull?.snapshot?.(); // Copyable A/B counts from the render-only non-vegetation distance culler.
    if (distance) lines.push('non-veg distance: ' + (distance.enabled ? distance.distanceTiles + ' tiles' : 'OFF')
      + ' hidden=' + distance.hidden + ' (chunk ' + distance.hiddenChunk + ', batch ' + distance.hiddenBatch
      + ', scenery ' + distance.hiddenScenery + ', instanced ' + distance.hiddenInstanced
      + ') candidates=' + distance.candidates + ' scan=' + distance.scanMs.toFixed(1) + 'ms');
    const persisted = window.__wildernessChunkPersistenceDebug?.(); // Adds save-state coverage to the mobile status panel.
    if (persisted) {
      lines.push('saved year=' + persisted.year + ' chunks=' + persisted.chunks + ' editedTiles=' + persisted.editedTiles);
    }
    for (const zone of data.zones) {
      const center = zone.center ? zone.center.x + ',' + zone.center.z : '-';
      lines.push(
        zone.mapId + ': center=' + center +
        ' '+zone.residencyMode+' loaded=' + zone.loaded + '/'+zone.totalChunks+' queued=' + zone.queued +
        ' last=' + zone.lastBuildMs + 'ms avg=' + zone.averageBuildMs + 'ms' +
        ' crossings=' + zone.centerChanges + ' lunge-priority=' + zone.lungePrioritizedBuilds + ' dropped=' + zone.queueDrops + ' cancelled=' + zone.stagedCancels +
        ' rebuilds=' + zone.rebuilds + (zone.lastRebuild ? ' (' + zone.lastRebuild.reason + ': ' + zone.lastRebuild.chunks + ')' : '')
      );
    }
    const uvUpload=window.TerrainJigsawUV?.snapshot?.(); // Mobile diagnostics for the same counters used by the hitch recorder.
    if(uvUpload?.stagedUv){
      const u=uvUpload.stagedUv;
      lines.push('terrain GPU: '+(uvUpload.stagedUvGpuUploadEnabled?'ON':'OFF')+' jobs='+u.gpuUploadJobs+' done='+u.gpuUploadCompleted+' steps='+u.gpuUploadSteps+' bytes='+u.gpuUploadBytes+' wait='+u.gpuUploadWaitFrames+' budget='+u.gpuUploadBudgetDeferrals+' fallback='+u.gpuUploadFallbacks+' cancel='+u.gpuUploadCancelled+' timeout='+u.gpuUploadTimeouts+' error='+u.gpuUploadErrors+' cleanupError='+u.gpuUploadCleanupErrors+' peakMs='+Number(u.gpuUploadStepMsMax||0).toFixed(2));
    }
    const slushPrediction = window.SlushDistanceLimit?.snapshot?.(); // Mobile-visible proof diagnostics.
    if (slushPrediction) lines.push('slush certificates: ' + (slushPrediction.predictiveEnabled ? 'on' : 'off') +
      ' reuse=' + slushPrediction.predictiveReuses + ' decisions avoided=' + slushPrediction.predictiveChecksAvoided +
      ' full scans=' + slushPrediction.predictiveScans);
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
    const residency=document.getElementById('wildernessResidencyMode');
    if(residency&&!residency.dataset.bound){
      residency.dataset.bound='true';residency.value=requestedResidency;
      residency.addEventListener('change',()=>setResidencyMode(residency.value));
    }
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
    const auditButton = document.getElementById('wildernessChunkAuditBtn'); // Used to expose the residency scan on mobile without DevTools.
    if (auditButton && !auditButton.dataset.wildernessChunkAuditBound) {
      auditButton.dataset.wildernessChunkAuditBound = 'true';
      auditButton.addEventListener('click', () => auditResidency());
    }
    refreshDebugText(true);
  }

  // Exact active staged context only; old cached loaders and manually baked groups cannot wait.
  function canWaitForGpu(group) {
    const controller=zones.get(group?.userData?.wildernessChunkMapId),staged=controller?.staged; // No scene scan or additional queue.
    return !!staged&&staged.group===group&&staged.ctx.forceSynchronous!==true&&
      (staged.cx!==controller.centerCx||staged.cz!==controller.centerCz); // A newly entered chunk never waits for asynchronous GPU preparation.
  }

  window.WildernessChunks = {
    canWaitForGpu,
    setLungePriorityEnabled(value) { lungePriorityEnabled = value !== false; return lungePriorityEnabled; },
    isLungePriorityEnabled: () => lungePriorityEnabled,
    init,
    createZone,
    destroyZone,
    primeZone,
    setResidencyMode,prepareArrival,arrivalStatus,cancelArrival,cancelGeneration,wantsFullArrival,gpuWarmupActive,isFullMode,getResidencyMode,isFullyResident,
    pinCinematicRegion,
    rebuildZone,
    rebuildZoneTiles,
    attachObject,
    update,
    snapshot,
    hitchContext:area=>zones.get(area)?.snapshot()||null,
    residencyVersion: () => residencyVersion,
    sceneResidencyVersion: scene=>sceneResidencyVersions.get(scene)||0,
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
