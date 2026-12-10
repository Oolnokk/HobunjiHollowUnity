// Owns generated animal texture lifetime. Live material maps stay pinned;
// old frames/removed animals share a bounded idle cache without losing detail.
(() => {
  'use strict';
  const caches = new Set(); // Contains only the two runtime cache owners, never animal objects.
  const disposedOwners = new WeakSet(); // Rejects late asynchronous loads for avatars already removed.
  const desktop8GiB = !globalThis.matchMedia?.('(pointer: coarse)')?.matches && (Number(globalThis.navigator?.deviceMemory)>=8 || (!Number(globalThis.navigator?.deviceMemory) && typeof globalThis.matchMedia==='function')); // Desktop defaults assume 8 GiB RAM, not VRAM; explicit low-memory/coarse devices retain the old limits.
  const UNUSED_BYTES_LIMIT = (desktop8GiB ? 96 : 24) * 1024 * 1024; // Per-cache estimated CPU canvas + GPU pair budget for unused frames.
  const UNUSED_ENTRY_LIMIT = desktop8GiB ? 256 : 64; // Also bounds tiny textures and key strings.
  const TOTAL_BYTES_LIMIT=(desktop8GiB?768:384)*1024*1024; // Combined generated-art estimate across cache owners, including warm preload frames.
  const WARM_ENTRY_LIMIT=4096; // Bound startup metadata even for unusually tiny generated frames.
  let aggregateBytes=0; // Updated on allocation/eviction, not by per-frame scans.
  const WORKING_SET_MS = 30000; // How long an on-screen animal's other frames (blink, run cycle) stay protected after last use.
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function estimateBytes(pair) {
    const image = pair.front?.image || pair.back?.image; // Both generated faces normally share a single canvas.
    const pixels = Math.max(1, Number(image?.width) || 1) * Math.max(1, Number(image?.height) || 1); // Native source dimensions; no downsampling.
    return Math.ceil(pixels * 4 * (1 + 2 * 4 / 3)); // One RGBA canvas plus two mipmapped GPU textures; approximate, not measured browser allocation.
  }

  // Generated frame keys are `${kind}|${frame}|${genotypeSignature}|${blink}`;
  // the signature itself may contain '|'. Every frame (idle/run/blink) of one
  // genotype forms a set that a moving animal cycles through constantly.
  function genotypeFrameSetKey(key) {
    const parts = String(key).split('|');
    return parts.length >= 4 ? [parts[0], ...parts.slice(2, -1)].join('|') : key;
  }

  function create(name, mirrors = null, pairMap = new Map(), options = {}) {
    // While any owner shows one frame of a set, the set's other frames that
    // were shown recently are kept too. Pinning only the bound frame let
    // walking/blinking animals evict the frames they had just left (each
    // composite is ~12MB against the original 24MB idle budget), so every frame swap
    // flashed the plain sprite and recomposed colors, patterns and eyes from
    // scratch. Frames an on-screen animal hasn't used for WORKING_SET_MS (run
    // frames of an animal standing still) stay evictable, bounding memory to
    // what animals are actually cycling through.
    const frameSetOf = typeof options.frameSetOf === 'function' ? options.frameSetOf : key => key;
    const setOwners = new Map(); // Set key -> number of owners currently bound to any of its frames.
    const entries = new Map(); // Key -> pair, estimated bytes, and live reference count.
    const unused = new Map(); // Least-recently-used ordinary idle entries, insertion ordered.
    const warmUnused=new Map(); // Separate evictable startup tier; ordinary trim never scans preloaded art.
    const waitingRefs = new Map(); // Temporary cutscene preload pins can precede asynchronous texture creation.
    const owners = new WeakMap(); // Avatar -> current key; never keeps an avatar alive itself.
    let unusedBytes = 0; // Tracks idle allocation estimates without scanning scenes.
    let totalBytes = 0; // Tracks all generated allocation estimates, including live material maps.
    let warmBytes=0; // Startup tier is idle, not a permanent live reference.
    let evictions = 0; // Reported in the existing mobile performance snapshot.

    function inWorkingSet(key, entry) {
      return (setOwners.get(frameSetOf(key)) || 0) > 0 && now() - entry.lastUsedAt < WORKING_SET_MS;
    }

    function adjustSetOwners(key, delta) {
      if (key == null) return;
      const set = frameSetOf(key);
      const after = Math.max(0, (setOwners.get(set) || 0) + delta);
      if (after) setOwners.set(set, after);
      else setOwners.delete(set);
    }

    function touchUnused(key, entry) {
      const tier=entry.warm?warmUnused:unused; // Keep the hot ordinary LRU separate from startup retention.
      if(tier.has(key))tier.delete(key);
      else if(entry.warm)warmBytes+=entry.bytes;
      else unusedBytes+=entry.bytes;
      tier.set(key,entry);
    }
    function removeUnused(key,entry){
      if(warmUnused.delete(key))warmBytes-=entry.bytes;
      if(unused.delete(key))unusedBytes-=entry.bytes;
    }
    function evict(key,entry){
      removeUnused(key,entry);
      totalBytes-=entry.bytes;aggregateBytes-=entry.bytes;
      entries.delete(key);pairMap.delete(key);
      mirrors?.front.delete(key);mirrors?.back.delete(key);
      entry.pair.front?.dispose?.();
      if(entry.pair.back!==entry.pair.front)entry.pair.back?.dispose?.();
      evictions++;
    }
    function trimPressure(protectedKey=null,includeWorkingSet=false){
      for(const tier of [warmUnused,unused]){
        for(const [key,entry] of tier){
          if(aggregateBytes<=TOTAL_BYTES_LIMIT)return;
          if(key===protectedKey||(!includeWorkingSet&&inWorkingSet(key,entry)))continue;
          evict(key,entry); // Unbound only; live material maps cannot be disposed here.
        }
      }
    }
    function trim(protectedKey = null) {
      for (const [key, entry] of unused) {
        if(unusedBytes<=UNUSED_BYTES_LIMIT&&unused.size<=UNUSED_ENTRY_LIMIT)break;
        if(key===protectedKey||inWorkingSet(key,entry))continue;
        evict(key,entry);
      }
      while(warmUnused.size>WARM_ENTRY_LIMIT){
        const [key,entry]=warmUnused.entries().next().value; // Oldest unbound startup entry.
        evict(key,entry);
      }
      if(aggregateBytes>TOTAL_BYTES_LIMIT){
        // Prefer stale unbound art across both caches before sacrificing recently used animation frames.
        for(const cache of caches)cache.trimPressure(cache===api?protectedKey:null,false);
        if(aggregateBytes>TOTAL_BYTES_LIMIT)for(const cache of caches)cache.trimPressure(cache===api?protectedKey:null,true);
      }
    }

    function get(key) {
      const entry = entries.get(key); // Promotes frequently reused idle/blink frames.
      if (!entry) return null;
      if (!entry.refs) touchUnused(key, entry);
      return entry.pair;
    }

    function put(key, pair) {
      const existing = entries.get(key); // Never overwrite a shared live pair after overlapping loads.
      if (existing) {
        if (existing.pair.front !== pair.front) pair.front?.dispose?.();
        if (existing.pair.back !== pair.back) pair.back?.dispose?.();
        return existing.pair;
      }
      pair.key = key;
      const entry = { pair, bytes: estimateBytes(pair), refs: waitingRefs.get(key) || 0, lastUsedAt: now() }; // Starts idle until a material owner binds it.
      waitingRefs.delete(key);
      entries.set(key, entry);
      pairMap.set(key, pair);
      mirrors?.front.set(key, pair.front);
      mirrors?.back.set(key, pair.back);
      totalBytes += entry.bytes; aggregateBytes += entry.bytes;
      if (!entry.refs) touchUnused(key, entry);
      trim(key);
      return pair;
    }

    function retain(owner, key) {
      if (!owner || disposedOwners.has(owner)) return false;
      const previousKey = owners.get(owner); // A frame change releases exactly one previous binding.
      if (previousKey === key) return !!key;
      const next = entries.get(key); // Acquire before releasing, so trimming cannot dispose the new bound pair.
      if (next) {
        next.refs++;
        next.lastUsedAt = now();
        removeUnused(key,next);next.warm=false; // A real actor consumes the startup tier; later release follows normal idle policy.
        owners.set(owner, key);
      } else if (key != null) {
        waitingRefs.set(key, (waitingRefs.get(key) || 0) + 1);
        owners.set(owner, key);
      } else owners.delete(owner);
      adjustSetOwners(key, 1); // Pin the new set before releasing the old frame, so a same-set swap never exposes it to trimming.
      const previous = entries.get(previousKey); // Shared pairs survive until the final material owner releases them.
      if (previous) previous.lastUsedAt = now();
      if (previous && --previous.refs === 0) touchUnused(previousKey, previous);
      else if (!previous && previousKey != null) releaseWaiting(previousKey);
      adjustSetOwners(previousKey, -1);
      trim();
      return key != null;
    }

    function releaseWaiting(key) {
      const remaining = (waitingRefs.get(key) || 0) - 1; // Cleans both failed and successful preload reservations.
      if (remaining > 0) waitingRefs.set(key, remaining);
      else waitingRefs.delete(key);
    }

    function release(owner,warm=false) {
      const key = owners.get(owner); // Idempotent cleanup, including repeated disposal wrappers.
      owners.delete(owner);
      const entry = entries.get(key);
      if (entry && --entry.refs === 0) {entry.warm=warm;touchUnused(key, entry);}
      else if (!entry && key != null) releaseWaiting(key);
      adjustSetOwners(key, -1);
      trim();
    }

    function snapshot() {
      return { name, entries: entries.size, livePairs: entries.size - unused.size - warmUnused.size, unusedPairs: unused.size + warmUnused.size, pinnedFrameSets: setOwners.size, estimatedBytes: totalBytes, unusedEstimatedBytes: unusedBytes, unusedBudgetBytes: UNUSED_BYTES_LIMIT, unusedEntryLimit: UNUSED_ENTRY_LIMIT, warmPairs:warmUnused.size,warmEstimatedBytes:warmBytes,aggregateEstimatedBytes:aggregateBytes,aggregateBudgetBytes:TOTAL_BYTES_LIMIT,aggregateOverBudgetBytes:Math.max(0,aggregateBytes-TOTAL_BYTES_LIMIT), evictions }; // On-demand scalars for mobile memory reports.
    }

    const keyFor = owner => owners.get(owner) ?? null; // The generated frame this owner currently has bound (or is waiting on).
    const api = { get, put, retain, release, releaseWarm:owner=>release(owner,true), trim, trimPressure, snapshot, keyFor }; // Narrow shared owner API used by farm and game.js.
    caches.add(api);
    return api;
  }

  // Genotype composites are built at native sprite size (1375x600 and up)
  // because every mask/recolor pass works per source pixel, but on screen a
  // creature never covers more than about half the game canvas. Storing the
  // full-size canvas plus its two GPU textures only adds mip levels the GPU
  // never samples, so the cached copy is scaled to that display bound.
  const MIN_DISPLAY_EDGE = 512; // Keeps close-ups on small or low-pixel-ratio canvases sharp.
  const MAX_DISPLAY_EDGE = 1024; // Upper bound even on very wide/high-DPI canvases.
  function displayEdgeCap() {
    const canvasWidth = Number(window.__hobunjiGameRenderer?.domElement?.width)
      || (Number(window.innerWidth) || 0) * (Number(window.devicePixelRatio) || 1);
    return Math.max(MIN_DISPLAY_EDGE, Math.min(MAX_DISPLAY_EDGE, Math.ceil((canvasWidth || 0) / 2)));
  }

  function fitGeneratedCanvas(canvas) {
    const width = Number(canvas?.width) || 0, height = Number(canvas?.height) || 0;
    if (!width || !height || typeof document === 'undefined') return canvas;
    const scale = displayEdgeCap() / Math.max(width, height);
    if (scale >= 1) return canvas;
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(width * scale));
    out.height = Math.max(1, Math.round(height * scale));
    const ctx = out.getContext('2d');
    if (!ctx) return canvas;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    return out;
  }

  // Plain (non-genotype) creature sprites are uploaded straight from their PNG
  // and some are authored far larger than they are ever shown: grehlr is
  // 3000x2250 (~36 MB of mipmapped GPU memory per frame, ~100 MB for its
  // idle/run frames) next to the 1024-px display bound used for composites
  // above. Scaling the long edge down once, at load, keeps every sprite at or
  // under this size; anything already smaller is returned untouched. Plane
  // size comes from modelWidth/spriteAspect and rig data is sprite-normalized,
  // so a uniform downscale does not move anchors. Overridable through
  // SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.maxSourceEdge.
  const DEFAULT_MAX_SOURCE_EDGE = 1536; // Leaves 1375-px art (gar-wolf) native; only 1536+ sprites are scaled.
  function maxSourceEdge() {
    const configured = Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.maxSourceEdge);
    return Number.isFinite(configured) && configured >= 256 ? configured : DEFAULT_MAX_SOURCE_EDGE;
  }

  function capSourceImage(image, maxEdge = maxSourceEdge()) {
    const width = Number(image?.naturalWidth || image?.width) || 0, height = Number(image?.naturalHeight || image?.height) || 0;
    if (!width || !height || typeof document === 'undefined') return image;
    const scale = maxEdge / Math.max(width, height);
    if (scale >= 1) return image;
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(width * scale));
    out.height = Math.max(1, Math.round(height * scale));
    const ctx = out.getContext('2d');
    if (!ctx) return image;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, out.width, out.height);
    return out;
  }

  // TextureLoader.load callback: swaps an oversized decoded image for its
  // capped canvas before the texture is first uploaded to the GPU.
  function capLoadedTexture(texture, maxEdge) {
    const capped = capSourceImage(texture?.image, maxEdge);
    if (capped && capped !== texture.image) { texture.image = capped; texture.needsUpdate = true; }
    return texture;
  }

  // Tiling material textures (crate planks, carved stone) are painted onto
  // surfaces that cover a few hundred screen pixels at most, yet crate_side.png
  // ships at 1378x1378 (~9.7 MB mipmapped). They get a tighter bound than
  // creature sprites. Overridable through
  // SCRATCHBONES_CONFIG.game.assets.furnitureTextureMaxEdge.
  const DEFAULT_FURNITURE_TEXTURE_MAX_EDGE = 512;
  function furnitureTextureMaxEdge() {
    const configured = Number(window.SCRATCHBONES_CONFIG?.game?.assets?.furnitureTextureMaxEdge);
    return Number.isFinite(configured) && configured >= 64 ? configured : DEFAULT_FURNITURE_TEXTURE_MAX_EDGE;
  }
  function capFurnitureTexture(texture) { return capLoadedTexture(texture, furnitureTextureMaxEdge()); }

  window.CreatureTextureCache = {
    fitGeneratedCanvas,
    capSourceImage,
    capLoadedTexture,
    capFurnitureTexture,
    furnitureTextureMaxEdge,
    create,
    genotypeFrameSetKey,
    isDisposed: owner => disposedOwners.has(owner),
    releaseOwner(owner) {
      if (!owner) return;
      disposedOwners.add(owner);
      for (const cache of caches) cache.release(owner);
    },
    snapshot: () => Array.from(caches, cache => cache.snapshot()),
  };
})();
