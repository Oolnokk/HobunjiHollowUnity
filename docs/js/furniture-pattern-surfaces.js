// Surface decorations use the same motif compositor as weaving and Color Pools.
// Records live on parts, so furniture imports, instance overrides and transforms keep them.
(() => {
  'use strict';
  const TILE_PX = 256; // Raster density for one pattern tile, independent of furniture dimensions.
  const MAX_ATLAS_PX = 1024; // Default longest atlas edge; ruin decorations may lower it through RuinPatternSurfaceRules.
  const CARVING_TRACK_MAX_MS = 90000; // A ruin torn down mid-carve must not leave a loading task (and every later loader) waiting forever.
  const ATLAS_QUANTUM_PX = 64; // Atlas edges round up to this step so similarly sized surfaces share one composited GPU tile.
  const textureCache = new WeakMap(); // Identical tiles share one GPU texture while any furniture material still uses it.
  const tileCache = new Map(); // {pending, pixels} per identical pattern/palette/size, least recently used first.
  // Bounded by memory, not count: a painted wagon alone uses dozens of small tiles, and a count limit made every
  // rebuild recompose all of them.
  const TILE_CACHE_PIXELS = 12 * 1024 * 1024;
  let tileCachePixels = 0;
  function cacheTile(key, pending, size) {
    tileCache.set(key, { pending, pixels: size[0] * size[1] });
    tileCachePixels += size[0] * size[1];
    while (tileCachePixels > TILE_CACHE_PIXELS && tileCache.size > 1) dropTile(tileCache.keys().next().value);
    pending.catch(() => dropTile(key));
  }
  function cachedTile(key) {
    const hit = tileCache.get(key);
    if (hit) { tileCache.delete(key); tileCache.set(key, hit); }
    return hit?.pending;
  }
  function dropTile(key) {
    const entry = tileCache.get(key);
    if (entry && tileCache.delete(key)) tileCachePixels -= entry.pixels;
  }
  const ruinSignalTextures = new Map(); // Keyed by resolved path: a ruin's tradition motif replaces the generic rune.
  let ruinSignalTexture = null; // Shared repository PNG rune used by interactive stone markings, never by the stone body.
  const ruinAwardTargets = new WeakMap(); // Maps visual-only ruin groups to their owning gameplay root without serializable object cycles.
  const hex = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || '') ? value : fallback;
  const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function normalize(record = {}) {
    return {
      ...record,
      slot: String(record.slot || 'surface'),
      mode: ['cloth', 'glass', 'engraving', 'paint'].includes(record.mode) ? record.mode : 'cloth',
      selector: String(record.selector || 'all'),
      scale: Math.max(.05, Math.min(20, finite(record.scale, 1))),
      palette: [hex(record.palette?.[0], '#b7a185'), hex(record.palette?.[1], '#315b67'),
        ...(record.palette?.[2] ? [hex(record.palette[2], hex(record.palette?.[1], '#315b67'))] : [])], // Optional third palette channel exclusively colors the overpass.
      engravingCoreOpacity: Number(record.opacity) === 0 ? 0 : Math.max(0,Math.min(1,finite(record.engravingCoreOpacity,.85))), // Core opacity is independent of the softer restored stroke.
      opacity: Math.max(0, Math.min(1, finite(record.opacity, record.mode === 'glass' ? .8 : record.mode === 'engraving' ? .5 : 1))),
      glowColor: hex(record.glowColor, '#ff7818'), // Used by the separate additive glyph pass; stone/base pixels are never tinted by the glow.
      glowIntensity: Math.max(0, Math.min(2, finite(record.glowIntensity, 0))), // Zero keeps every existing pattern visually unchanged.
      glowPulseSpeed: Math.max(0, Math.min(16, finite(record.glowPulseSpeed, 1.4))), // Cycles/second; runtime may accelerate it as a fuse approaches zero.
      glowPulseDepth: Math.max(0, Math.min(1, finite(record.glowPulseDepth, .35))), // Fraction of the glow intensity modulated by the pulse.
    };
  }

  function resolvePattern(record) {
    if (record.pattern?.motifDataUrl || record.pattern?.motifUrl || record.pattern?.customMotifId) return record.pattern;
    const id = record.patternId; // Supports owned character patterns and repo-authored decorative defaults.
    return window.PatternLibrary?.getById?.(id)
      || window.RepoPatternLibrary?.getCachedById?.(id)
      || window.PatternLibrary?.getCatalog?.().find(entry => entry.id === id)?.pattern
      || null;
  }

  async function editablePattern(record) {
    const pattern = resolvePattern(record); // Authoring requires ink bytes; runtime references may only carry a URL or MotifStore key.
    if (!pattern || pattern.motifDataUrl) return pattern;
    if (pattern.customMotifId) {
      const motifDataUrl = await window.MotifStore?.loadMotif?.(pattern.customMotifId); // Export a portable snapshot rather than a browser-specific database reference.
      return motifDataUrl ? {...pattern,motifDataUrl} : pattern;
    }
    const repo = record.patternId ? await window.RepoPatternLibrary?.getEditableById?.(record.patternId) : null; // Preloaded repo ink retains instance-authored placement settings.
    if (repo?.motifDataUrl) return {...repo,...pattern,motifDataUrl:repo.motifDataUrl};
    if (!pattern.motifUrl) return pattern;
    const image = await new Promise((resolve,reject)=>{ const source = new Image(); source.crossOrigin='anonymous'; source.onload=()=>resolve(source); source.onerror=()=>reject(new Error('Could not read the pattern image')); source.src=pattern.motifUrl; }); // CORS must precede src for exported/readable canvas pixels.
    const canvas = document.createElement('canvas'); // Read the actual motif into the existing sketch editor, instead of opening an empty drawing.
    canvas.width=image.naturalWidth || image.width; canvas.height=image.naturalHeight || image.height;
    canvas.getContext('2d').drawImage(image,0,0);
    return {...pattern,motifDataUrl:canvas.toDataURL('image/png')};
  }

  function placedPatterns(record, patternOverride, size) {
    const patterns = [...(record.patterns?.length ? record.patterns : [resolvePattern(record)])].slice(0, 2); // Copy the stack so editing one instance cannot change another or the library.
    if (patternOverride) patterns[0] = patternOverride;
    return patterns.filter(Boolean).map((pattern, index) => {
      const placement = record.layerTransforms?.[index]; // Optional instance settings preserve older authored transforms unchanged.
      const raster = size[2] || 1;
      if (!placement) return {...pattern, renderRasterScale:raster};
      return {...pattern, renderRasterScale:raster,
        tiling:placement.tiling !== false,
        usageScaleMultiplier:finite(pattern.usageScaleMultiplier,1) * Math.max(.1, Math.min(20,finite(placement.scale,1))),
         motifScale: Math.max(.05, Math.min(20, finite(pattern.motifScale,1) * finite(placement.motifScale,1))), // Instance-only motif zoom.
        usageRotationDeg:finite(pattern.usageRotationDeg,0) + finite(placement.rotationDeg,0),
        usageOffsetX:finite(pattern.usageOffsetX,0) * raster + finite(placement.offsetX,0) * TILE_PX / record.scale * raster,
        usageOffsetY:finite(pattern.usageOffsetY,0) * raster + finite(placement.offsetY,0) * TILE_PX / record.scale * raster}; // Offsets are surface tile units, independent of atlas resolution.
    });
  }

  function patternCatalog() {
    return [...(window.PatternLibrary?.getCatalog?.() || []), ...(window.PatternLibrary?.listAvailable?.() || []), ...(window.RepoPatternLibrary?.listCached?.() || [])];
  }

  function placementControls(host, baseInput, dyeInput, overpassInput = null, getPrimaryId = null, playerMode = false) {
    const controls = document.createElement('div'); // The same controls author defaults and per-instance furniture/window overrides.
    controls.innerHTML = '<label>Game base dye <select data-dye-base></select></label><label>Game pattern dye <select data-dye-ink></select></label><label>Game overpass dye <select data-dye-overpass></select></label>' +
      '<div class="furniture-pattern-simple"><button type="button" data-random-frame-0>Randomize framing — primary pattern</button><output data-random-status-0 aria-live="polite"></output><label>Overpass pattern <select data-overpass></select></label><button type="button" data-random-frame-1>Randomize framing — overpass</button><output data-random-status-1 aria-live="polite"></output></div>' +
      '<details class="furniture-pattern-advanced"><summary>Advanced pattern placement</summary><p>Offsets use surface tile units: X right, Y down. A non-tiling layer stamps its motif once.</p>' +
      [0,1].map(index => `<fieldset><legend>${index ? 'Overpass' : 'Primary pattern'}</legend>
        <label><input data-repeat-${index} type="checkbox" checked>Repeat / tile</label>
        <label>Scale multiplier <input data-zoom-${index} type="range" min="0.1" max="20" step="0.1" value="1" aria-label="${index ? "Overpass" : "Primary"} pattern scale"></label><output data-zoom-value-${index}>1.0×</output>
        <label>Motif scale <input data-motif-${index} type="range" min="0.1" max="3" step="0.05" value="1" aria-label="${index ? "Overpass" : "Primary"} motif scale"></label><output data-motif-value-${index}>1.00×</output>
        <label>Rotation (degrees) <input data-rotation-${index} type="range" min="-180" max="180" step="1" value="0" aria-label="${index ? "Overpass" : "Primary"} pattern rotation"></label><output data-rotation-value-${index}>0°</output>
        <label>X offset <input data-x-${index} type="range" min="-10" max="10" step="0.05" value="0" aria-label="${index ? "Overpass" : "Primary"} pattern X offset"></label><output data-x-value-${index}>0.00</output>
        <label>Y offset <input data-y-${index} type="range" min="-10" max="10" step="0.05" value="0" aria-label="${index ? "Overpass" : "Primary"} pattern Y offset"></label><output data-y-value-${index}>0.00</output></fieldset>`).join('') + '</details>';
    host.appendChild(controls);
    // Keep arrows in both game furniture/rug menus and standalone furniture authoring tools.
    const addArrows = window.PatternQuickControls?.addArrowButtons || (node => {
      for (const slider of node.querySelectorAll?.('input[type="range"]') || []) {
        if (slider.dataset.arrowButtons) continue;
        slider.dataset.arrowButtons = 'yes';
        const wrap = document.createElement('span'); // Slider remains intact between native controller-focusable buttons.
        wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;max-width:100%';
        slider.before(wrap); wrap.appendChild(slider);
        for (const dir of [-1, 1]) {
          const button = document.createElement('button');
          button.type = 'button'; button.textContent = dir < 0 ? '‹' : '›';
          button.setAttribute('aria-label', (dir < 0 ? 'Decrease ' : 'Increase ') + (slider.getAttribute('aria-label') || 'pattern setting'));
          button.style.cssText = 'min-width:30px;min-height:30px;border:1px solid #78908b;border-radius:6px;background:#22302f;color:#fff';
          button.addEventListener('click', () => {
            if (slider.disabled) return;
            const next = Math.min(Number(slider.max), Math.max(Number(slider.min), Number((Number(slider.value) + dir * Number(slider.step || .1)).toFixed(5))));
            slider.value = String(next);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
          });
          if (dir < 0) wrap.prepend(button); else wrap.appendChild(button);
        }
      }
    });
    addArrows(controls);
    const field = name => controls.querySelector(`[data-${name}]`); // Scoped fields allow multiple authoring panels without ID collisions.
    for(let index=0;index<2;index++) for(const name of ['zoom','motif','rotation','x','y']) field(`${name}-${index}`)?.addEventListener?.('input',()=>{const output=field(`${name}-value-${index}`),value=Number(field(`${name}-${index}`).value);if(output)output.textContent=name==='zoom'?`${value.toFixed(1)}×`:name==='motif'?`${value.toFixed(2)}×`:name==='rotation'?`${value}°`:value.toFixed(2);});
    let currentRecord = {}; // Menu-local snapshot, reset whenever the selected furniture surface changes.
    let frameDrafts = [null, null]; // Each draft belongs to its selected motif, never the library.
    let rerollers = [null, null]; // Repeated rolls use the original frame scale for each layer.
    const selectedId = index => index ? field('overpass').value : (getPrimaryId?.() ?? currentRecord.patternId ?? '');
    function selectedPattern(index, id) {
      if (index === 0) return id === (currentRecord.patternId || '') ? currentRecord.patterns?.[0] || resolvePattern(currentRecord) : resolvePattern({patternId:id});
      if (!id) return null;
      return id === (currentRecord.overpassPatternId || '__custom') ? currentRecord.patterns?.[1] || resolvePattern({patternId:id}) : resolvePattern({patternId:id});
    }
    function refreshFrameButton(index) {
      const id = selectedId(index); // Keep controls inert until the selected motif exists.
      const pattern = selectedPattern(index, id);
      const button = field(`random-frame-${index}`), output = field(`random-status-${index}`);
      if (button) {
        button.disabled = !pattern || !window.PatternQuickControls?.createFrameReroller;
        button.hidden = button.disabled;
      }
      if (output) output.textContent = frameDrafts[index]?.id === id ? 'Frame randomized — apply settings to save' : '';
    }
    for (let index = 0; index < 2; index++) {
      const button = field(`random-frame-${index}`);
      if (!button) continue;
      button.onclick = () => {
        const id = selectedId(index);
        const pattern = selectedPattern(index, id);
        if (!pattern || !window.PatternQuickControls?.createFrameReroller) return;
        if (frameDrafts[index]?.id !== id) {
          rerollers[index] = window.PatternQuickControls.createFrameReroller();
          frameDrafts[index] = null;
        }
        const draft = rerollers[index](frameDrafts[index]?.pattern || pattern);
        frameDrafts[index] = { id, pattern:draft };
        refreshFrameButton(index);
      };
    }
    field('overpass')?.addEventListener?.('change', () => { frameDrafts[1] = null; rerollers[1] = null; refreshFrameButton(1); });
    const catalogDyes = () => (window.DyeSystem?.getCatalog?.() || window.ScratchbonesAccount?.getDyeCatalog?.() || window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || []).filter(dye => (dye.group || 'cloth') === 'cloth');
    const dyes = () => { if(playerMode) window.DyeSystem?.ensureCollection?.(); return playerMode ? catalogDyes().filter(dye=>window.DyeSystem?.owns?.(dye.id)) : catalogDyes(); };
    const patternChoices = () => playerMode ? (window.PatternLibrary?.listAvailable?.() || []) : patternCatalog();
    const populate = (select, entries, first, selected) => {
      select.replaceChildren(); select.add(new Option(first,''));
      const seen = new Set();
      for (const entry of entries) if(entry.id && !seen.has(entry.id)) {seen.add(entry.id);select.add(new Option(entry.label || entry.name || entry.id,entry.id));}
      select.value = selected || '';
    };
    for (const [name,input] of [['base',baseInput],['ink',dyeInput], ...(overpassInput ? [['overpass',overpassInput]] : [])]) {
      field(`dye-${name}`).onchange = () => { const dye=dyes().find(entry=>entry.id===field(`dye-${name}`).value); if(dye?.hex)input.value=dye.hex; };
      input.addEventListener?.('input', () => { field(`dye-${name}`).value=dyes().find(entry=>entry.hex?.toLowerCase()===input.value.toLowerCase())?.id || ''; });
      if (playerMode) {
        input.closest('label')?.classList.add('game-choice-native'); // Raw arbitrary colors remain a developer-authoring feature only.
        window.GameChoicePalette?.bindDye(field(`dye-${name}`),{title:(name==='ink'?'Pattern':name==='base'?'Base':'Overpass')+' dye',currentHex:()=>input.value});
      }
    }
    if (playerMode) window.GameChoicePalette?.bindPattern(field('overpass'),{title:'Overpass pattern',getPattern:id=>selectedPattern(1,id)});
    return {
      addArrows, // The surrounding furniture/rug modal also has a separate tile-size slider.
      refresh(record = {}) {
        currentRecord = record;
        frameDrafts = [null, null];
        rerollers = [null, null];
        for (const [name,input] of [['base',baseInput],['ink',dyeInput], ...(overpassInput ? [['overpass',overpassInput]] : [])]) populate(field(`dye-${name}`),dyes(),playerMode?'Current color':'Custom color',dyes().find(entry=>entry.hex?.toLowerCase()===input.value.toLowerCase())?.id);
        if (!overpassInput) field('dye-overpass').disabled = true;
        const entries=[...patternChoices()];
        if(record.patterns?.[1] && !entries.some(entry=>entry.id===record.overpassPatternId))entries.unshift({id:record.overpassPatternId || '__custom',label:'Current overpass'});
        populate(field('overpass'),entries,'None',record.patterns?.[1] ? record.overpassPatternId || '__custom' : '');
        for(let index=0;index<2;index++) {
          const transform=record.layerTransforms?.[index] || {}, pattern=record.patterns?.[index] || (index===0 ? resolvePattern(record) : null);
          field(`repeat-${index}`).checked=transform.tiling ?? pattern?.tiling !== false;
          for(const [name,key,fallback] of [['zoom','scale',1],['motif','motifScale',1],['rotation','rotationDeg',0],['x','offsetX',0],['y','offsetY',0]]) { const value=finite(transform[key],fallback),input=field(`${name}-${index}`); if(name==='rotation'){input.min=Math.min(-180,value);input.max=Math.max(180,value);} else if(name==='x'||name==='y'){input.min=Math.min(-10,value);input.max=Math.max(10,value);} input.value=value; const output=field(`${name}-value-${index}`); if(output)output.textContent=name==='zoom'?`${value.toFixed(1)}×`:name==='motif'?`${value.toFixed(2)}×`:name==='rotation'?`${value}°`:value.toFixed(2); }
        }
        refreshFrameButton(0); refreshFrameButton(1);
      },
      primaryChanged() {
        frameDrafts[0] = null; rerollers[0] = null; refreshFrameButton(0);
      },
      read(record) {
        const primaryId = getPrimaryId?.() ?? record.patternId ?? '';
        const changedPrimary = primaryId !== (record.patternId || '');
        const patterns=[...(record.patterns?.length ? record.patterns : [resolvePattern(record)])].slice(0,2), id=field('overpass').value;
        if (changedPrimary) patterns[0] = resolvePattern({patternId:primaryId});
        if(!id)patterns.length=1;
        else if(id!==(record.overpassPatternId || '__custom') || !patterns[1])patterns[1]=resolvePattern({patternId:id});
        if (frameDrafts[0]?.id === primaryId) patterns[0] = frameDrafts[0].pattern;
        if (id && frameDrafts[1]?.id === id) patterns[1] = frameDrafts[1].pattern;
        const primary = changedPrimary || frameDrafts[0]?.id === primaryId ? patterns[0] || null : record.pattern;
        const layerTransforms=[0,1].map(index=>({tiling:field(`repeat-${index}`).checked,
          scale:Math.max(.1,Math.min(20,finite(field(`zoom-${index}`).value,1))),motifScale:Math.max(.1,Math.min(3,finite(field(`motif-${index}`).value,1))),rotationDeg:finite(field(`rotation-${index}`).value,0),
          offsetX:finite(field(`x-${index}`).value,0),offsetY:finite(field(`y-${index}`).value,0)}));
        return {...record,patternId:primaryId || null,pattern:primary,patterns,overpassPatternId:id || null,layerTransforms}; // Snapshot + transforms serialize with the existing part/instance record.
      }
    };
  }

  const RETRY_DELAYS_MS = [6000, 15000, 45000]; // First delay outlasts RepoPatternLibrary's failed-load cooldown.
  const ASSET_BASE = globalThis.document?.currentScript?.src ? new URL('../', document.currentScript.src).href : ''; // docs/, from any page that loads this module.
  const backdrops = new Map(); // Texture file name -> promise of its image.
  function loadBackdrop(name) {
    if (!/^[\w-]+\.png$/.test(name)) return Promise.resolve(null);
    if (!backdrops.has(name)) backdrops.set(name, new Promise(resolve => {
      const image = new Image();
      image.crossOrigin = 'anonymous'; // Hosts such as githack can serve assets from another origin; a tainted canvas would hide the whole surface.
      image.onload = () => resolve(image);
      image.onerror = () => { backdrops.delete(name); resolve(null); }; // Falls back to the plain dyed base; a later render retries.
      image.src = `${ASSET_BASE}assets/textures/${name}`;
    }));
    return backdrops.get(name);
  }
  function dyedBackdrop(image, name, color) {
    const rgb = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
    if (typeof window.getShadeFillCanvas !== 'function') return image;
    return window.getShadeFillCanvas(image, `furniture-backdrop:${name}`, { mode: 'shadeFill', rgb, options: window.getPortraitTintingConfig?.() }); // Same recolor as building textures.
  }

  // `outline: true` on a paint record: a thick black border round the strokes, as the other pattern systems give.
  // The ink mask is stamped round a circle (wrapping at the edges, since the tile repeats) and the paint laid on top.
  const PAINT_OUTLINE_PX = 3; // At full tile density; wider floods the gaps of a dense motif black.
  function outlinedPaint(mask, painted, radius) {
    const { width, height } = painted;
    const out = document.createElement('canvas');
    out.width = width; out.height = height;
    const brush = out.getContext('2d');
    const steps = Math.max(8, radius * 4);
    for (let i = 0; i < steps; i++) {
      const angle = i / steps * Math.PI * 2, dx = Math.round(Math.cos(angle) * radius), dy = Math.round(Math.sin(angle) * radius);
      for (const x of [dx - width, dx, dx + width]) for (const y of [dy - height, dy, dy + height]) brush.drawImage(mask, x, y);
    }
    brush.globalCompositeOperation = 'source-in';
    brush.fillStyle = '#000'; brush.fillRect(0, 0, width, height);
    brush.globalCompositeOperation = 'source-over';
    brush.drawImage(painted, 0, 0);
    return out;
  }

  async function renderTile(raw, patternOverride, size = [TILE_PX, TILE_PX]) {
    const record = normalize(raw); // Validation is shared by the author preview and runtime.
    if(record.solid){const canvas=document.createElement('canvas');canvas.width=size[0];canvas.height=size[1];const ctx=canvas.getContext('2d');ctx.fillStyle=record.palette[0];ctx.fillRect(0,0,canvas.width,canvas.height);return canvas;} // Solid glass shares the same pane and projected-light path without inventing a motif.
    if (!patternOverride && !resolvePattern(record)) await window.RepoPatternLibrary?.load?.();
    const pattern = patternOverride || record.patterns?.[0] || resolvePattern(record); // Never mutate a shared library definition.
    if (!pattern) throw new Error(`Pattern unavailable: ${record.patternId || 'custom'}`);
    const compositor = window.ClothingWeavingSystem?.applyPatternStackToTintedImage; // Canonical tiling, inversion, thickness and overpass implementation.
    if (!compositor) throw new Error('The weaving pattern renderer has not loaded');
    const patterns = placedPatterns(record, patternOverride, size); // Furniture previews share the canonical primary/overpass stack.
    if (patterns[1] && record.palette[2]) patterns[1] = { ...patterns[1], inkColorHex: record.palette[2] }; // The third dye is an instance placement color, not a mutation of a saved motif.
    const key = JSON.stringify([record.mode, record.palette, patterns, size, record.outline === true, record.mode === 'engraving' ? [record.opacity,record.engravingCoreOpacity] : null]); // Scale/opacity belong to placement rather than the reusable tile pixels.
    const hit = cachedTile(key);
    if (hit) return hit;
    if (record.mode === 'paint') { // The slow part is the ink mask, which no colour changes; tinting it is instant.
      const maskKey = JSON.stringify(['paint-mask', patterns.map(({ inkColorHex, ...shape }) => shape), size]);
      let mask = cachedTile(maskKey);
      if (!mask) {
        const base = document.createElement('canvas');
        base.width = size[0]; base.height = size[1];
        const brush = base.getContext('2d');
        brush.fillStyle = '#c0c0c0'; brush.fillRect(0, 0, base.width, base.height);
        mask = compositor(base, patterns, record.palette[1], `furniture:${maskKey}`, base, 'woven-motif', { inkOnly: true, cache: false }); // Ink only: the surface shows between strokes.
        cacheTile(maskKey, mask, size);
      }
      const tinted = mask.then(ink => {
        const painted = document.createElement('canvas'); // Never mutate the cached mask.
        painted.width = size[0]; painted.height = size[1];
        const brush = painted.getContext('2d');
        brush.drawImage(ink, 0, 0);
        brush.globalCompositeOperation = 'source-in';
        brush.fillStyle = record.palette[1]; brush.fillRect(0, 0, painted.width, painted.height);
        return record.outline === true ? outlinedPaint(ink, painted, Math.max(1, Math.round(PAINT_OUTLINE_PX * (size[2] || 1)))) : painted;
      });
      cacheTile(key, tinted, size);
      return tinted;
    }
    const pending = (async () => {
      const canvas = document.createElement('canvas'); // Solid dyed base provides the same opaque eligibility mask as cloth.
      canvas.width = size[0]; canvas.height = size[1];
      const ctx = canvas.getContext('2d'); // Neutral gray is eligible for shade-fill; authored white is intentionally protected by ColorFill.
      ctx.fillStyle = '#c0c0c0'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      const backdrop = record.backdrop && record.mode === 'cloth' ? await loadBackdrop(record.backdrop) : null; // Cloth weave behind the pattern.
      const area = [0, 0, canvas.width, canvas.height]; // Backed atlases are never padded, so this is exactly the surface.
      if (backdrop) ctx.drawImage(backdrop, ...area);
      const shading = document.createElement('canvas'); // Separate pre-tint reference required by the canonical compositor.
      shading.width = canvas.width; shading.height = canvas.height;
      shading.getContext('2d').drawImage(canvas, 0, 0);
      ctx.fillStyle = record.palette[0]; ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (backdrop) ctx.drawImage(dyedBackdrop(backdrop, record.backdrop, record.palette[0]), ...area);
      const result = await compositor(canvas, patterns, record.palette[1], `furniture:${key}`, shading, 'woven-motif', {inkOnly: record.mode === 'engraving', cache:false});
      if (record.mode !== 'engraving') return result;
      const engraving = document.createElement('canvas'); // Never mutate the compositor's cached mask.
      engraving.width = canvas.width; engraving.height = canvas.height;
      engraving.getContext('2d').drawImage(result, 0, 0);
      const core = await compositor(canvas, patterns.map(entry=>({...entry,motifThinPx:finite(entry.motifThinPx,0)+2,renderRasterScale:size[2] || 1})), record.palette[1], `furniture-core:${key}`, shading, 'woven-motif', {inkOnly:true,cache:false}); // Exactly the authoring slider's two-source-pixel thinning, including inversion and frame/mesh transforms.
      return window.HobunjiSpritePngSurface.carveCanvas(engraving,core,{strokeOpacity:.65*Math.min(.5,record.opacity),coreOpacity:record.engravingCoreOpacity});
    })();
    cacheTile(key, pending, size);
    return pending;
  }

  // Planar-region identity of a triangle (rounded normal + plane offset), in
  // mesh-local space. Ruin rules pass the regions they want patterned as
  // record.allowRegions so trims, insides and slivers of a mesh can be left plain.
  function regionKey(nx, ny, nz, d) {
    const r = v => Math.round(v * 20) / 20 + 0;
    return `${r(nx)},${r(ny)},${r(nz)}@${Math.round(d * 50) / 50 + 0}`;
  }

  function matches(record, nx, ny, nz) {
    if (Array.isArray(record.normal)) {
      const length = Math.hypot(...record.normal); // Recognized editor surfaces retain their own local direction.
      return length > 0 && (nx * record.normal[0] + ny * record.normal[1] + nz * record.normal[2]) / length > .97;
    }
    if (record.selector === 'top') return ny > .7;
    if (record.selector === 'bottom') return ny < -.7;
    if (record.selector === 'sides') return Math.abs(ny) < .7;
    if (record.selector === 'pillar-wrap') return true; // The ruin pillar's original side UVs plus planar end faces in a single overlay/draw call.
    if (record.selector === 'front') return nz > .7;
    if (record.selector === 'back') return nz < -.7;
    return true;
  }

  function surfaceGeometry(mesh, record, part = {}) {
    const THREE = window.THREE; // Uses the source's triangle topology so decorations match curved/tapered surfaces.
    const source = mesh.geometry; // Only this part's own faces are sampled; decals and VFX remain separate.
    const position = source?.getAttribute?.('position');
    if (!position) return null;
    const indices = source.index; // Both imported indexed geometry and editor triangle soup are supported.
    const count = indices ? indices.count : position.count;
    const vertices = [], uvs = [], axes = [], weights = [], baseUvs = [], materialIds = []; // Temporary arrays exist only during construction, never per frame.
    const allowRegions = record.allowRegions ? new Set(record.allowRegions) : null; // Optional planar-region whitelist (ruin rules).
    const bounds = {x:0,y:0,z:0}; // Dimensions of the actual source geometry anchor the curved unwrap in all three axes.
    for (let i=0;i<position.count;i++) {
      bounds.x=Math.max(bounds.x,Math.abs(position.array[i*3]));
      bounds.y=Math.max(bounds.y,Math.abs(position.array[i*3+1]));
      bounds.z=Math.max(bounds.z,Math.abs(position.array[i*3+2]));
    }
    const curved = ['cylinder','disc','legRound','barrel','cup','sphere'].includes(part.kind); // Curved side groups use angular coordinates rather than switching box planes.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(); // Reused triangle scratch vectors.
    const edge = new THREE.Vector3(), normal = new THREE.Vector3(); // Reused normal computation for selection and offset.
    for (let first = 0; first + 2 < count; first += 3) {
      const materialIndex = source.groups?.find(group=>first>=group.start&&first<group.start+group.count)?.materialIndex || 0; // Each overlay triangle retains its underlying surface material.
      a.fromBufferAttribute(position, indices ? indices.getX(first) : first);
      b.fromBufferAttribute(position, indices ? indices.getX(first + 1) : first + 1);
      c.fromBufferAttribute(position, indices ? indices.getX(first + 2) : first + 2);
      edge.subVectors(b, a); normal.subVectors(c, a).cross(edge).negate().normalize();
      // Ruin ceiling region keys were measured in world space; a rotated XY roof has a local +Z normal.
      // The explicit whitelist is authoritative for that underside, while authored furniture selectors remain local.
      if (!(allowRegions&&record.selector==='bottom')&&!matches(record, normal.x, normal.y, normal.z)) continue;
      if (allowRegions && !allowRegions.has(regionKey(normal.x, normal.y, normal.z, normal.dot(a)))) continue;
      if (record.localCentroid && record.dimensions) {
        const center = record.localCentroid.map((value, axis) => value * finite(part.transform?.[['sx','sy','sz'][axis]], record.dimensions[axis]) / Math.max(.001, record.dimensions[axis])); // Keep the authored face plane attached during piece resizing.
        if (Math.abs(normal.dot(a) - normal.x * center[0] - normal.y * center[1] - normal.z * center[2]) > .02) continue;
      }
      const direction = record.normal || [normal.x,normal.y,normal.z]; // Selected planar faces share one projection even when individual triangles are slightly tilted.
      const perimeterUnwrap = record.selector === 'sides' || (record.selector === 'pillar-wrap' && Math.abs(normal.y) < .7); // Broken pillars retain precisely the intact pillar's four-face side UVs; only end faces use planar UVs.
      const axis = perimeterUnwrap ? 'z' : Math.abs(direction[1]) >= Math.max(Math.abs(direction[0]), Math.abs(direction[2])) ? 'y' : Math.abs(direction[0]) >= Math.abs(direction[2]) ? 'x' : 'z'; // Stable box projection uses actual local dimensions, not normalized bounds.
      const angles = [a,b,c].map(point => (Math.atan2(point.z / (bounds.z || 1), point.x / (bounds.x || 1)) + Math.PI*2) % (Math.PI*2)); // Shared edge vertices keep identical coordinates; only the back closing seam is unwrapped.
      if (Math.max(...angles)-Math.min(...angles)>Math.PI) for(let i=0;i<3;i++) if(angles[i]<Math.PI) angles[i]+=Math.PI*2;
      let vertex = 0; // Associates triangle vertices with their seam-corrected angle.
      for (const point of [a, b, c]) {
        const sourceIndex = indices ? indices.getX(first+vertex) : first+vertex, sourceUv = source.getAttribute('uv'); // Texture masking uses original PNG coordinates, independently of motif atlas coordinates.
        baseUvs.push(sourceUv?.array[sourceIndex*2] || 0,sourceUv?.array[sourceIndex*2+1] || 0); materialIds.push(materialIndex);
        vertices.push(point.x, point.y, point.z); // Polygon offset prevents z-fighting without opening cracks between neighboring triangle planes.
        let u = axis === 'x' ? point.z : point.x; // Default planar mapping is continuous across the selected face.
        let ux=axis === 'x' ? 0 : point.x, uz=axis === 'x' ? point.z : 0; // Linear coordinates let non-uniform resizing preserve the side perimeter.
        let v = axis === 'y' ? -point.z : point.y;
        let uAxis = axis === 'x' ? 2 : 0, vAxis = axis === 'y' ? 2 : 1;
        if (part.kind === 'sphere') {
          const equatorialRadius=Math.sqrt((bounds.x*bounds.x+bounds.z*bounds.z)/2);
          const verticalRadius=Math.max(.001,bounds.y);
          const latitude=Math.asin(Math.max(-1,Math.min(1,point.y/verticalRadius)));
          u=angles[vertex]*equatorialRadius;
          v=(latitude+Math.PI/2)*verticalRadius;
          uAxis=3;vAxis=4; // Longitude scales with equatorial X/Z; latitude scales with vertical Y.
        } else if (perimeterUnwrap && curved) {
          u = angles[vertex] * Math.sqrt((bounds.x*bounds.x+bounds.z*bounds.z)/2);
          uAxis=3;
        } else if (perimeterUnwrap) {
          ux=normal.z > .7 ? point.x : normal.x > .7 ? bounds.x : normal.z < -.7 ? 2*bounds.x-point.x : 3*bounds.x;
          uz=normal.z > .7 ? 0 : normal.x > .7 ? bounds.z-point.z : normal.z < -.7 ? 2*bounds.z : 3*bounds.z+point.z;
          u=ux+uz;
        } // One perimeter coordinate continues around rectangular pillars.
        uvs.push(u / record.scale, v / record.scale);
        vertex++;
        axes.push(uAxis,vAxis);
        weights.push(ux/record.scale,uz/record.scale); // U axis may depend on both X and Z for a continuous box-side unwrap.
      }
    }
    if (!vertices.length) return null;
    const geometry = new THREE.BufferGeometry(); // Each instance owns its overlay geometry and material.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('patternBaseSurfaceUv',new THREE.Float32BufferAttribute(baseUvs,2));
    geometry.userData.patternMaterialIds=materialIds;
    geometry.computeVertexNormals();
    geometry.userData.patternBaseUvs = new Float32Array(uvs);
    geometry.userData.patternUvAxes = new Uint8Array(axes);
    geometry.userData.patternUvWeights = new Float32Array(weights);
    geometry.userData.patternSideRadii = [bounds.x,bounds.z];
    return geometry;
  }

  function splitSurfaceMaterials(geometry) {
    const ids = [...new Set(geometry.userData.patternMaterialIds)]; // Source material groups may use different PNGs within the same selected surface.
    if(ids.length===1)return [{geometry,index:ids[0]}];
    const atlas = geometry.userData; // All partitions share full-surface bounds, preserving pattern phase across material/plane joins.
    const result = ids.map(index=>{
      const positions=[],uvs=[],baseUvs=[],base=[],axes=[],weights=[]; // Construction-only arrays contain this source material's triangles.
      for(let vertex=0;vertex<atlas.patternMaterialIds.length;vertex++)if(atlas.patternMaterialIds[vertex]===index) {
        positions.push(...geometry.getAttribute('position').array.slice(vertex*3,vertex*3+3));
        uvs.push(...geometry.getAttribute('uv').array.slice(vertex*2,vertex*2+2));baseUvs.push(...geometry.getAttribute('patternBaseSurfaceUv').array.slice(vertex*2,vertex*2+2));
        base.push(...atlas.patternBaseUvs.slice(vertex*2,vertex*2+2));axes.push(...atlas.patternUvAxes.slice(vertex*2,vertex*2+2));weights.push(...atlas.patternUvWeights.slice(vertex*2,vertex*2+2));
      }
      const part = new window.THREE.BufferGeometry(); // Each overlay owns only its partition geometry.
      part.setAttribute('position',new window.THREE.Float32BufferAttribute(positions,3));part.setAttribute('uv',new window.THREE.Float32BufferAttribute(uvs,2));part.setAttribute('patternBaseSurfaceUv',new window.THREE.Float32BufferAttribute(baseUvs,2));part.computeVertexNormals();
      part.userData={patternBaseUvs:new Float32Array(base),patternUvAxes:new Uint8Array(axes),patternUvWeights:new Float32Array(weights),patternSideRadii:atlas.patternSideRadii,patternAtlas:atlas};
      return {geometry:part,index};
    });
    geometry.dispose();return result;
  }

  const backingMaskUniforms=new WeakMap(); // Overlay material -> its backing uniforms, read per draw by the node port.
  const bannerWindUniforms=new WeakMap(); // Banner material -> its wind uniforms, read per draw by the node port.
  const backingLevels = new WeakMap(); // Base texture image -> median opaque non-ink luminance, the 1.0 anchor for relative shading.
  function backingLevel(image) {
    if (backingLevels.has(image)) return backingLevels.get(image);
    let level = 0;
    try {
      const canvas = document.createElement('canvas'); // One small readback per base image, never per frame.
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, 128, 128);
      const data = ctx.getImageData(0, 0, 128, 128).data, lums = [];
      for (let i = 0; i < data.length; i += 4) {
        const lum = (.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]) / 255;
        if (data[i + 3] && lum > 0) lums.push(lum);
      }
      lums.sort((x, y) => x - y);
      level = lums[lums.length >> 1] || 0; // Median: the typical texel keeps the chosen dye exactly; grain and ink vary around it.
    } catch (_) { level = 0; } // Unreadable (tainted) source: keep the flat dye rather than guess.
    backingLevels.set(image, level);
    return level;
  }

  // shadeBacking: the overlay is an opaque dye drawn over a textured face, so it
  // takes the covered texture's relative light/dark instead of painting it flat.
  function installBlackTextureMask(overlay, source, materialIndex, shadeBacking = false) {
    const THREE=window.THREE, uniforms={map:{value:null},enabled:{value:0},transform:{value:new THREE.Matrix3()},size:{value:new THREE.Vector2(1,1)},level:{value:0}}; // Shared with this overlay's shader; original texture transforms stay authoritative.
    const compile=overlay.material.onBeforeCompile,key=overlay.material.customProgramCacheKey?.bind(overlay.material); // Preserve banner wind and the canonical PNG material pipeline.
    overlay.material.onBeforeCompile=shader=>{
      compile?.call(overlay.material,shader);
      shader.uniforms.patternBackingMap=uniforms.map;shader.uniforms.patternBackingEnabled=uniforms.enabled;shader.uniforms.patternBackingTransform=uniforms.transform;shader.uniforms.patternBackingSize=uniforms.size;shader.uniforms.patternBackingLevel=uniforms.level;
      shader.vertexShader='attribute vec2 patternBaseSurfaceUv; varying vec2 patternBackingUv;\n'+shader.vertexShader;
      shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\npatternBackingUv = patternBaseSurfaceUv;');
      shader.fragmentShader='uniform sampler2D patternBackingMap; uniform float patternBackingEnabled; uniform mat3 patternBackingTransform; uniform vec2 patternBackingSize; uniform float patternBackingLevel; varying vec2 patternBackingUv;\n'+shader.fragmentShader;
      shader.fragmentShader=shader.fragmentShader.replace('#include <alphatest_fragment>',`#include <alphatest_fragment>
        if(patternBackingEnabled > 0.5) {
          vec2 backingUv=(patternBackingTransform*vec3(patternBackingUv,1.0)).xy;
          backingUv=(floor(backingUv*patternBackingSize)+0.5)/patternBackingSize;
          vec4 backing=texture2D(patternBackingMap,backingUv,-100.0);
          if(backing.a > 0.0 && max(backing.r,max(backing.g,backing.b)) < 0.000001) discard;
          if(patternBackingLevel > 0.0 && backing.a > 0.0) diffuseColor.rgb *= clamp(dot(backing.rgb, vec3(0.2126,0.7152,0.0722)) / patternBackingLevel, 0.18, 1.25);
        }`); // Nearest source texel at base mip: pure black fully masks every pattern mode; transparent black never masks.
    };
    overlay.material.customProgramCacheKey=()=>`${key?.() || ''}:black-backing-mask-v3`;
    // WebGPURenderer: the same backing discard after the alpha test (js/node-material-ports.js). Read per draw.
    backingMaskUniforms.set(overlay.material,uniforms);
    const ports=window.HobunjiNodePorts;
    ports?.extend(overlay.material,'setupDiffuseColor','black-backing-mask-v3',function blackBackingNode(builder,base){
      const result=base(),{If,Discard,attribute,vec3,max,floor,varying,dot,clamp,diffuseColor}=THREE.TSL,U=({material})=>ports.lookup(backingMaskUniforms,material);
      const backingMap=ports.textureFromDrawn(frame=>U(frame)?.map.value),enabled=ports.fromDrawn(0,frame=>U(frame)?.enabled.value);
      const transform=ports.fromDrawn(new THREE.Matrix3(),frame=>U(frame)?.transform.value),size=ports.fromDrawn(new THREE.Vector2(1,1),frame=>U(frame)?.size.value),level=ports.fromDrawn(0,frame=>U(frame)?.level.value);
      If(enabled.greaterThan(0.5),()=>{
        const backingUv=transform.mul(vec3(varying(attribute('patternBaseSurfaceUv','vec2'),'patternBackingUv'),1)).xy;
        const backing=backingMap.sample(floor(backingUv.mul(size)).add(0.5).div(size)).level(0);
        If(backing.a.greaterThan(0).and(max(backing.r,max(backing.g,backing.b)).lessThan(0.000001)),()=>{Discard();});
        If(level.greaterThan(0).and(backing.a.greaterThan(0)),()=>{diffuseColor.rgb.mulAssign(clamp(dot(backing.rgb,vec3(0.2126,0.7152,0.0722)).div(level),0.18,1.25));});
      });
      return result;
    });
    const before=overlay.onBeforeRender; // Update late-loaded/replaced base maps without rebuilding geometry or sampling CPU pixels per frame.
    overlay.onBeforeRender=function(renderer,scene,camera,geometry,overlayMaterial,group){
      before?.call(this,renderer,scene,camera,geometry,overlayMaterial,group);
      const material=Array.isArray(source.material)?source.material[materialIndex]:source.material,map=material?.map; // Resolve the actual material currently used by this furniture face.
      const image=map?.image,width=image?.naturalWidth || image?.width,height=image?.naturalHeight || image?.height; // Loader completion activates masking automatically.
      uniforms.enabled.value=map&&width&&height?1:0;uniforms.map.value=map || null;
      if(uniforms.enabled.value){if(map.matrixAutoUpdate)map.updateMatrix();uniforms.transform.value.copy(map.matrix);uniforms.size.value.set(width,height);}
      uniforms.level.value=shadeBacking&&uniforms.enabled.value?backingLevel(image):0;
      overlay.userData.furniturePattern.blackTextureMask=!!uniforms.enabled.value;
      overlay.userData.furniturePattern.shadesBacking=uniforms.level.value>0;
    };
  }

  function retainTexture(canvas) {
    let entry = textureCache.get(canvas); // UV density lives in geometry, so shared textures never need per-instance rotation/repeat changes.
    if (!entry) {
      const THREE = window.THREE, png = window.HobunjiSpritePngSurface; // Canonical PNG texture creation remains authoritative.
      const texture = png?.makeCanvasTexture?.(THREE, canvas, 'furniture-pattern') || new THREE.CanvasTexture(canvas);
      texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping; // Full surface atlas must never repeat an arbitrary crop of a rotated lattice.
      entry = {canvas,texture,refs:0};
      const dispose = texture.dispose.bind(texture); // External generic mesh cleanup cannot destroy a tile still used by other furniture.
      texture.dispose = () => { if (!entry.refs) dispose(); };
      textureCache.set(canvas,entry);
    }
    entry.refs++;
    return entry;
  }

  function releaseTexture(entry) {
    if (!entry || --entry.refs > 0) return;
    textureCache.delete(entry.canvas);
    entry.texture.dispose();
  }

  function installEngravingGlow(overlay, texture, sourceMesh, record) {
    const intensity = Math.max(0, Number(record.glowIntensity) || 0);
    if (record.mode !== 'engraving' || intensity <= 0 || overlay.userData.engravingGlowMesh) return null;
    const THREE = window.THREE;
    if (!THREE?.MeshBasicMaterial || !THREE?.Mesh) return null;
    const material = new THREE.MeshBasicMaterial({
      map:texture, color:record.glowColor, transparent:true, opacity:0,
      depthWrite:false, depthTest:true, side:sourceMesh.userData?.ruinCeilingPattern?THREE.FrontSide:THREE.DoubleSide,
      blending:THREE.AdditiveBlending, polygonOffset:true,
      polygonOffsetFactor:-2, polygonOffsetUnits:-2,
    }); // Uses the already-carved engraving alpha; the opaque stone never enters this pass.
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          diffuseColor.a *= texture2D(map, vUv).a;
        #endif
      `); // The carved core is nearly black. Sample its coverage without multiplying the emitted color by its dark ink.
    };
    window.HobunjiNodePorts?.mapAlphaOnly(material); // WebGPURenderer twin of the patch above.
    const glow = new THREE.Mesh(overlay.geometry, material);
    glow.name = 'engraving-glyph-glow';
    glow.raycast = () => {};
    glow.frustumCulled = false;
    glow.renderOrder = (overlay.renderOrder || 0) + 1;
    glow.onBeforeRender = () => {
      const live = sourceMesh.userData?.furniturePatternGlowState || {};
      const currentIntensity = Math.max(0, Math.min(2,
        finite(live.intensity, intensity)));
      const speed = Math.max(0, Math.min(16,
        finite(live.pulseSpeed, record.glowPulseSpeed)));
      const depth = Math.max(0, Math.min(1,
        finite(live.pulseDepth, record.glowPulseDepth)));
      const phase = live.phase ?? (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000 * speed * Math.PI * 2;
      material.opacity = currentIntensity * (1 - depth + depth * (.5 + .5 * Math.sin(phase)));
      material.visible = currentIntensity > .001;
      const color = live.color || record.glowColor;
      if (material.color?.set && color !== material.userData?.lastGlowColor) {
        material.color.set(color);
        material.userData ||= {};
        material.userData.lastGlowColor = color;
      }
    };
    overlay.add(glow); // Child-local coordinates exactly match the underlying engraved mesh, including a sphere's unwrap.
    overlay.userData.engravingGlowMesh = glow;
    return glow;
  }

  function createStoneSignalBatch(count, options = {}) {
    const THREE = window.THREE; // Keep one draw call for many stateful plates without ever recoloring their stone instances.
    if (!THREE?.InstancedMesh || !THREE?.PlaneGeometry || !THREE?.InstancedBufferAttribute || !THREE?.TextureLoader || !Number.isInteger(count) || count < 1) return null;
    {
      const path = window.RuinEmblem?.resolve?.('assets/textures/decals/ruin_glyph_rune.png') || 'assets/textures/decals/ruin_glyph_rune.png';
      ruinSignalTexture = ruinSignalTextures.get(path);
      if (!ruinSignalTexture) {
        ruinSignalTexture = new THREE.TextureLoader().load(path);
        if (THREE.SRGBColorSpace) ruinSignalTexture.colorSpace = THREE.SRGBColorSpace;
        ruinSignalTextures.set(path, ruinSignalTexture);
      }
    }
    const geometry = new THREE.PlaneGeometry(Math.max(.1,Number(options.width)||.34),Math.max(.1,Number(options.height)||.34));
    geometry.rotateX?.(-Math.PI/2); // World-space up-facing glyph without rotating instance translations.
    const material = new THREE.MeshBasicMaterial({
      map:ruinSignalTexture,color:0xffffff,transparent:true,opacity:.92,
      depthWrite:false,depthTest:true,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,
    });
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          diffuseColor.a *= texture2D(map, vUv).a;
        #endif
      `);
    }; // Glowing white glyph ink, tinted only by instanceColor; the stone beneath remains unmodified.
    window.HobunjiNodePorts?.mapAlphaOnly(material); // WebGPURenderer twin of the patch above.
    const batch = new THREE.InstancedMesh(geometry,material,count);
    batch.count=0;
    batch.instanceColor=new THREE.InstancedBufferAttribute(new Float32Array(count*3),3); // Initialized before setColorAt when count is zero (Three r128).
    batch.name='ruin-stone-interaction-glyphs';
    batch.userData.ruinStoneSignalBatch=true;
    batch.userData.devRuinFootprintIgnore=true;
    batch.frustumCulled=false;
    batch.renderOrder=2;
    batch.raycast=()=>{};
    return batch;
  }

  function attachStoneSignal(mesh, options = {}) {
    const THREE = window.THREE; // Reuse the existing PNG decal pipeline without repainting the stone material.
    if (!mesh?.add || !THREE?.TextureLoader || !THREE?.MeshBasicMaterial || !THREE?.PlaneGeometry) return null;
    {
      const path = window.RuinEmblem?.resolve?.('assets/textures/decals/ruin_glyph_rune.png') || 'assets/textures/decals/ruin_glyph_rune.png';
      ruinSignalTexture = ruinSignalTextures.get(path);
      if (!ruinSignalTexture) {
        ruinSignalTexture = new THREE.TextureLoader().load(path);
        if (THREE.SRGBColorSpace) ruinSignalTexture.colorSpace = THREE.SRGBColorSpace;
        ruinSignalTextures.set(path, ruinSignalTexture);
      }
    }
    const size = mesh.geometry?.parameters || {}; // Centered box/cylinder dimensions locate the actual visible face.
    const face = options.face || 'top'; // Top plates and upright projectile plaques share the same glowing glyph.
    const width = Math.max(.1, Number(options.width) || .34), height = Math.max(.1, Number(options.height) || width);
    const material = new THREE.MeshBasicMaterial({
      map:ruinSignalTexture, color:options.idleColor || '#e59a56',
      transparent:true, opacity:.72, depthWrite:false, depthTest:true,
      side:THREE.DoubleSide, blending:THREE.AdditiveBlending,
      polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2,
    }); // The carved_smooth.png pixels underneath never change when the puzzle state changes.
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          diffuseColor.a *= texture2D(map, vUv).a;
        #endif
      `); // The PNG's dark ink cannot multiply away its emitted glyph color.
    };
    window.HobunjiNodePorts?.mapAlphaOnly(material); // WebGPURenderer twin of the patch above.
    const glyph = new THREE.Mesh(new THREE.PlaneGeometry(width,height),material);
    glyph.name = 'ruin-stone-interaction-glyph';
    glyph.raycast = () => {};
    glyph.renderOrder = 2;
    glyph.userData.devRuinFootprintIgnore = true;
    glyph.userData.ruinStoneSignalGlyph = true;
    const lift = .012;
    const extentY = (Number(size.height) || .06) * .5;
    const extentX = (Number(size.width) || Number(size.radiusTop) * 2 || .5) * .5;
    const extentZ = (Number(size.depth) || Number(size.radiusTop) * 2 || .5) * .5;
    if (face === 'top') {glyph.rotation.x = -Math.PI/2; glyph.position.y = extentY + lift;}
    else if (face === 'left' || face === 'right') {
      glyph.rotation.y = face === 'right' ? Math.PI/2 : -Math.PI/2;
      glyph.position.x = (face === 'right' ? 1 : -1) * (extentX + lift);
    } else {
      glyph.rotation.y = face === 'back' ? Math.PI : 0;
      glyph.position.z = (face === 'back' ? -1 : 1) * (extentZ + lift);
    }
    mesh.add(glyph);
    const state = {texture:'ruin_glyph_rune.png',face,active:false}; // Exposed to mobile diagnostics.
    mesh.userData ||= {};
    mesh.userData.ruinStoneSignal = state;
    const setActive = active => {
      state.active = active === true;
      state.pressed = active === 'pressed'; // A held pressure plate glows amber; solved mechanisms glow green.
      material.color.set(state.active ? (options.activeColor || '#69ffc4')
        : state.pressed ? (options.pressedColor || '#ffd77c') : (options.idleColor || '#e59a56'));
      material.opacity = state.active || state.pressed ? 1 : .72;
    };
    setActive(options.active);
    return {glyph,setActive}; // Ruin cleanup disposes owned geometry/material; the PNG texture is shared.
  }

  function setGlowState(root, state = {}) {
    if (!root?.traverse) return false;
    const normalized = {
      intensity:Math.max(0, Math.min(2, finite(state.intensity, 0))),
      pulseSpeed:Math.max(0, Math.min(16, finite(state.pulseSpeed, 1.4))),
      pulseDepth:Math.max(0, Math.min(1, finite(state.pulseDepth, .35))),
      ...(Number.isFinite(state.phase) ? {phase:state.phase} : {}),
      ...( /^#[0-9a-f]{6}$/i.test(state.color || '') ? { color:state.color } : {}),
    };
    root.traverse(node => {
      if (node.userData?.furniturePattern) {
        const source = node.parent;
        if (source?.userData) source.userData.furniturePatternGlowState = normalized;
      }
    });
    return true;
  }

  function overlayMaterial(record, side) {
    const THREE = window.THREE, png = window.HobunjiSpritePngSurface; // Reuses the canonical unlit surface factory.
    const decal = record.mode === 'engraving' || record.mode === 'paint';
    const options = { side, transparent:decal || record.opacity < 1, depthWrite:!decal && record.opacity >= 1, opacity:record.mode === 'engraving' ? 1 : record.opacity, alphaTest:decal ? .001 : png?.alphaTest?.() };
    const material = png?.makeMaterial?.(THREE, null, 'furniture-pattern', options) || new THREE.MeshBasicMaterial(options);
    material.polygonOffset = true; material.polygonOffsetFactor = -1; material.polygonOffsetUnits = -1;
    return material;
  }

  function applyPart(mesh, part) {
    const records = Array.isArray(part?.patternSurfaces) ? part.patternSurfaces : []; // Unknown metadata survives the base editor's part normalization.
    if (!records.length || !mesh) return mesh;
    const THREE = window.THREE;
    const pieceScale = Number(part.patternScale) > 0 ? Number(part.patternScale) : null; // Furniture Author per-piece override for every pattern on this part.
    for (const raw of records) {
      const record = normalize({...raw, scale: Number(raw.scaleOverride) > 0 ? raw.scaleOverride : pieceScale ?? raw.scale}); // Copy per-instance settings; authored recipes remain immutable. Dev rule > piece override > slot scale.
      const complete = surfaceGeometry(mesh, record, part);
      if (!complete) continue;
      for(const {geometry,index:materialIndex} of splitSurfaceMaterials(complete)) {
      const side=mesh.userData?.ruinCeilingPattern?THREE.FrontSide:THREE.DoubleSide; // Preserve the roof's overhead-camera backface culling.
      const material = overlayMaterial(record, side);
      const overlay = new THREE.Mesh(geometry, material); // Surface child inherits furniture transforms and existing disposal lifecycle.
      overlay.name = `pattern:${record.slot}`;
      if (record.layer) overlay.renderOrder = record.layer; // Stacked paint on one face: higher layers draw over lower ones.
      overlay.visible = false; // Keep the furniture's authored base visible until its composed tile is ready.
      overlay.userData.furniturePattern = { slot: record.slot, mode: record.mode, patternId: record.patternId || 'custom', palette: record.palette, scale: record.scale, status: 'loading' };
      overlay.userData.devRuinFootprintIgnore = true;
      overlay.raycast = () => {}; // Visual decoration does not claim interactions, collision or Pixel Probe hits.
      if (part.kind === 'banner') installBannerWind(overlay, part);
      retainPatternScale(overlay, record);
      installBlackTextureMask(overlay,mesh,materialIndex,record.mode==='cloth'&&!record.backdrop); // A backed cloth already carries its own weave shading.
      mesh.add(overlay);
      let ownedTexture = null; // Material disposal releases exactly one reference to a shared GPU tile.
      let disposed = false; // Prevents asynchronous tile completion from reviving disposed preview/world objects.
      let settle = null; // Resolves once this surface stops loading (ready, failed, skipped or disposed); a rescale never reopens it.
      overlay.userData.patternSettled = new Promise(resolve => { settle = resolve; }); // Area loaders hold on this (decorateRuin tracks it).
      material.addEventListener?.('dispose', () => {
        settle();
        if (disposed) return;
        disposed = true;
        const glow=overlay.userData.engravingGlowMesh;
        if (glow?.parent) overlay.remove(glow);
        glow?.material?.dispose?.(); // The additive glyph pass owns a material, but borrows the base engraving geometry and tile texture.
        releaseTexture(ownedTexture);
      });
      let generation = 0; // Discard stale atlas loads if an instance is resized again before composition finishes.
      let retries = 0; // A dropped pattern fetch must not hide the surface (e.g. a whole banner) for the rest of the session.
      overlay.userData.refreshPatternAtlas = size => {
        const request = ++generation; // Each rescale owns one asynchronous atlas generation.
        overlay.userData.patternReady = renderTile(record, null, size).then(canvas => { // Preview callers can await the exact atlas uploaded by this surface.
          if (disposed || request !== generation) return;
          const previousTexture = ownedTexture; // Both decal passes borrow this retained texture.
          ownedTexture = retainTexture(canvas);
          material.map = ownedTexture.texture; material.needsUpdate = true;
          overlay.visible = true; overlay.userData.furniturePattern.status = 'ready'; settle();
          const glow = overlay.userData.engravingGlowMesh; // A resized atlas must update both passes before the old texture is released.
          if (glow) glow.material.map = ownedTexture.texture;
          else installEngravingGlow(overlay, ownedTexture.texture, mesh, record); // A separate additive pass makes only the cut-out glyph pixels emit light.
          releaseTexture(previousTexture);
          if (record.mode === 'glass') syncGlass(mesh);
        }).catch(error => {
          if (disposed || request !== generation) return;
          overlay.visible = false; overlay.userData.furniturePattern.status = error.message; settle();
          const delay = RETRY_DELAYS_MS[retries++];
          if (delay) setTimeout(() => { if (!disposed && request === generation) overlay.userData.refreshPatternAtlas(size); }, delay);
          else console.warn('[FurniturePatternSurfaces] giving up on pattern', record.patternId || 'custom', error);
        });
      };
      overlay.onBeforeRender(); // Build the first atlas while invisible; later render hooks react only to resizing.
      if (overlay.userData.furniturePattern.status === 'skipped') { settle(); mesh.remove(overlay); material.dispose(); geometry.dispose(); } // Slivers too small to show a motif cost a draw call and an atlas for nothing.
      }
    }
    return mesh;
  }

  // One render-only mesh for several finished engravings below `root`, in root's space: their atlases copied side by side
  // into one, the same material and backing mask. Null when they cannot be drawn together exactly.
  const MERGE_GUTTER_PX = 2, MERGE_MAX_PX = 2048; // Linear filtering without mipmaps reads at most one texel past an edge.
  function mergeEngravings(root, overlays) {
    const THREE = window.THREE, first = overlays[0], backing = first?.parent?.material;
    const plain = overlay => {
      const material = overlay.material, image = material.map?.image;
      return overlay.userData.furniturePattern?.mode === 'engraving' && overlay.userData.furniturePattern.status === 'ready'
        && !overlay.children.length && !!image?.width && !!image.height && material.map.flipY
        && material.side === first.material.side && material.opacity === first.material.opacity && material.alphaTest === first.material.alphaTest
        && material.color.equals(first.material.color) && overlay.renderOrder === first.renderOrder && overlay.layers.mask === first.layers.mask
        && overlay.matrixWorld.determinant() > 0
        && !Array.isArray(overlay.parent.material) && overlay.parent.material.map === backing.map; // The mask reads one covered texture.
    };
    if (overlays.length < 2 || Array.isArray(backing) || !overlays.every(plain)) return null;
    const places = new Map(); // Atlas image -> its place, stacked top to bottom; repeated atlases share one.
    let width = 0, height = 0, vertices = 0;
    for (const overlay of overlays) {
      const image = overlay.material.map.image;
      vertices += overlay.geometry.attributes.position.count;
      if (places.has(image)) continue;
      places.set(image, { x:MERGE_GUTTER_PX, y:height + MERGE_GUTTER_PX });
      width = Math.max(width, image.width + 2 * MERGE_GUTTER_PX); height += image.height + 2 * MERGE_GUTTER_PX;
    }
    if (width > MERGE_MAX_PX || height > MERGE_MAX_PX) return null;
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = false;
    for (const [image, { x, y }] of places) {
      const w = image.width, h = image.height;
      for (const [sx, sw, dx, dw] of [[0, 1, x - MERGE_GUTTER_PX, MERGE_GUTTER_PX], [0, w, x, w], [w - 1, 1, x + w, MERGE_GUTTER_PX]])
        for (const [sy, sh, dy, dh] of [[0, 1, y - MERGE_GUTTER_PX, MERGE_GUTTER_PX], [0, h, y, h], [h - 1, 1, y + h, MERGE_GUTTER_PX]])
          ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh); // Edges repeat into the gutter, like the source's clamped wrapping.
    }
    const arrays = { position:new Float32Array(vertices * 3), normal:new Float32Array(vertices * 3), uv:new Float32Array(vertices * 2), patternBaseSurfaceUv:new Float32Array(vertices * 2) };
    const toRoot = new THREE.Matrix4(), inverse = root.matrixWorld.clone().invert(), normalMatrix = new THREE.Matrix3(), point = new THREE.Vector3();
    let v = 0;
    for (const overlay of overlays) {
      const { position, normal, uv, patternBaseSurfaceUv } = overlay.geometry.attributes, image = overlay.material.map.image, place = places.get(image);
      normalMatrix.getNormalMatrix(toRoot.multiplyMatrices(inverse, overlay.matrixWorld));
      for (let i = 0; i < position.count; i++, v++) {
        point.fromBufferAttribute(position, i).applyMatrix4(toRoot).toArray(arrays.position, v * 3);
        point.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize().toArray(arrays.normal, v * 3);
        arrays.uv[v * 2] = (place.x + uv.getX(i) * image.width) / width;
        arrays.uv[v * 2 + 1] = 1 - (place.y + (1 - uv.getY(i)) * image.height) / height; // flipY: v runs up from the image's bottom row.
        arrays.patternBaseSurfaceUv[v * 2] = patternBaseSurfaceUv.getX(i); arrays.patternBaseSurfaceUv[v * 2 + 1] = patternBaseSurfaceUv.getY(i);
      }
    }
    const geometry = new THREE.BufferGeometry();
    for (const [name, array] of Object.entries(arrays)) geometry.setAttribute(name, new THREE.BufferAttribute(array, array.length / vertices));
    const material = overlayMaterial({ mode:'engraving', opacity:first.material.opacity }, first.material.side);
    material.color.copy(first.material.color);
    const texture = window.HobunjiSpritePngSurface?.makeCanvasTexture?.(THREE, canvas, 'furniture-pattern') || new THREE.CanvasTexture(canvas);
    material.map = texture;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'pattern:merged-engravings';
    mesh.renderOrder = first.renderOrder; mesh.layers.mask = first.layers.mask;
    mesh.raycast = () => {};
    mesh.matrixAutoUpdate = false;
    Object.assign(mesh.userData, { furniturePattern:{ slot:'merged', mode:'engraving', status:'merged' }, devRuinFootprintIgnore:true, hobunjiRenderProxy:true, geometryAutoLODExclude:true });
    installBlackTextureMask(mesh, first.parent, 0);
    return { mesh, dispose() { mesh.parent?.remove(mesh); mesh.dispatchEvent({ type:'dispose' }); geometry.dispose(); material.dispose(); texture.dispose(); } };
  }

  function syncGlass(mesh) {
    const patterns = mesh.children.filter(child => child.userData?.furniturePattern?.mode === 'glass' && child.userData.furniturePattern.status === 'ready'); // Rebuilt only when decoration changes, never each frame.
    for (const pane of mesh.children) {
      const source = pane.userData?.daylightWindowSource; // Keep the daylight descriptor active while replacing its plain visual.
      if (!source) continue;
      source.patternMeshes = patterns.filter(child => child.userData.furniturePattern.slot === source.surfaceId || !child.userData.furniturePattern.slot.includes(':surface:'));
      pane.material.visible = !source.patternMeshes.length;
      source.projectionPalette = source.patternMeshes[0]?.userData?.furniturePattern?.palette || null; // Shared fake daylight softly blends these authored dyes; no texture or floor projection is needed.
    }
  }

  function retainPatternScale(mesh, record = {}) {
    const base = mesh.geometry.userData.patternBaseUvs, axes = mesh.geometry.userData.patternUvAxes; // Rest UVs retain authored coordinates without cumulative drift.
    const previous = [-1, -1, -1], lengths = [1, 1, 1, 1, 1]; // Reused scale scratch; axes 3/4 are curved equator/latitude scale channels.
    const beforeRender = mesh.onBeforeRender; // Preserve the banner's existing time update.
    mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
      beforeRender?.call(this, renderer, scene, camera, geometry, material, group);
      const matrix = mesh.matrixWorld.elements; // Column lengths remove translation/rotation while preserving non-uniform world scale.
      for (let axis = 0; axis < 3; axis++) lengths[axis] = Math.hypot(matrix[axis * 4], matrix[axis * 4 + 1], matrix[axis * 4 + 2]);
      if (Math.abs(lengths[0]-previous[0]) < 1e-6 && Math.abs(lengths[1]-previous[1]) < 1e-6 && Math.abs(lengths[2]-previous[2]) < 1e-6) return;
      const uv = mesh.geometry.getAttribute('uv'); // Resample only when the furniture was resized; ordinary frames do no buffer writes.
      const weights=mesh.geometry.userData.patternUvWeights,radii=mesh.geometry.userData.patternSideRadii; // Source unwrap metadata is immutable across resizes.
      lengths[3]=Math.hypot(radii[0]*lengths[0],radii[1]*lengths[2])/Math.max(.001,Math.hypot(...radii)); // Elliptical side mapping retains one consistent circumference scale.
      lengths[4]=lengths[1]; // Spherical latitude tracks the source mesh's independent vertical scale.
      const atlas=mesh.geometry.userData.patternAtlas || mesh.geometry.userData; // Partitions share the original full selected-surface extent.
      let minU=Infinity,maxU=-Infinity,minV=Infinity,maxV=-Infinity;
      for(let i=0;i<atlas.patternBaseUvs.length;i++) {
        const value=i%2 || atlas.patternUvAxes[i]===3 ? atlas.patternBaseUvs[i]*lengths[atlas.patternUvAxes[i]] : atlas.patternUvWeights[i]*lengths[0]+atlas.patternUvWeights[i+1]*lengths[2]; // Non-uniform scale retains continuous coordinates across all source materials.
        if(i%2){minV=Math.min(minV,value);maxV=Math.max(maxV,value);}else{minU=Math.min(minU,value);maxU=Math.max(maxU,value);}
      }
      for(let i=0;i<base.length;i++)uv.array[i]=i%2 || axes[i]===3 ? base[i]*lengths[axes[i]] : weights[i]*lengths[0]+weights[i+1]*lengths[2];
      const width=Math.max(.001,maxU-minU),height=Math.max(.001,maxV-minV); // World dimensions determine pixel extent while authored meshScale determines motif density.
      if (record.minSurfaceTiles > 0 && Math.min(width,height) < record.minSurfaceTiles) { mesh.visible = false; mesh.userData.furniturePattern.status = 'skipped'; return; } // Ruin-only: a strip thinner than a fraction of one tile cannot show a motif.
      const density=Math.min(Number(record.tilePx) > 0 ? Number(record.tilePx) : TILE_PX,(Number(record.maxAtlasPx) > 0 ? Number(record.maxAtlasPx) : MAX_ATLAS_PX)/Math.max(width,height)); // Bound mobile GPU allocation while preserving aspect and pattern size.
      const quantize=px=>px>ATLAS_QUANTUM_PX && !record.backdrop?Math.ceil(px/ATLAS_QUANTUM_PX)*ATLAS_QUANTUM_PX:Math.max(1,Math.ceil(px)); // Shared atlas sizes let repeated pieces reuse one tile; a stretched backing and centred motif need the exact surface instead.
      const size=[quantize(width*density),quantize(height*density),density/TILE_PX]; // The surface uses the lower-left part of its (possibly padded) atlas at the exact density.
      const fillU=width*density/size[0],fillV=height*density/size[1];
      for(let i=0;i<base.length;i+=2) {uv.array[i]=(uv.array[i]-minU)/width*fillU;uv.array[i+1]=(uv.array[i+1]-minV)/height*fillV;}
      mesh.userData.refreshPatternAtlas?.(size);
      uv.needsUpdate = true;
      for (let axis = 0; axis < 3; axis++) previous[axis] = lengths[axis];
    };
  }

  function installBannerWind(mesh, part) {
    const uniforms = { time: { value: 0 }, strength: { value: Math.max(0, Math.min(.5, finite(part.bannerWindStrength, .1))) } }; // Shared by this banner's shader and render hook.
    const height = Math.max(.01, finite(part.transform?.sy, 1)); // Top edge remains pinned; movement grows toward the bottom.
    const outward = part.bannerWindOutwardOnly === true; // Wall banners: cloth swings out of its +Z face or sideways, never back into the wall behind it.
    const key = `furniture-banner:${height}${outward ? ':outward' : ''}`;
    mesh.material.onBeforeCompile = shader => {
      shader.uniforms.bannerTime = uniforms.time; shader.uniforms.bannerStrength = uniforms.strength;
      shader.vertexShader = `uniform float bannerTime; uniform float bannerStrength;\n${shader.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>\nfloat hanging = clamp(0.5 - position.y / ${height.toFixed(6)}, 0.0, 1.0);\nfloat bannerWave = sin(bannerTime * 2.0 + position.x * 4.0 + hanging * 3.0);\n${outward ? 'transformed.z += (0.5 + 0.5 * bannerWave) * bannerStrength * hanging;\ntransformed.x += sin(bannerTime * 1.3 + hanging * 2.0) * bannerStrength * 0.5 * hanging;' : 'transformed.z += bannerWave * bannerStrength * hanging;'}`);
    };
    mesh.material.customProgramCacheKey = () => key;
    // WebGPURenderer: the same hanging sway in positionNode (js/node-material-ports.js).
    bannerWindUniforms.set(mesh.material, uniforms);
    delete mesh.material.setupDiffuseColor; delete mesh.material.setupPosition; // Like the GLSL hook above, replace (not chain) earlier patches.
    const ports = window.HobunjiNodePorts;
    ports?.extend(mesh.material, 'setupPosition', key, function bannerWindNode(builder, base) {
      const { positionGeometry, clamp, sin, vec3 } = window.THREE.TSL, U = ({ material }) => ports.lookup(bannerWindUniforms, material);
      const time = ports.fromDrawn(0, frame => U(frame)?.time.value), strength = ports.fromDrawn(0, frame => U(frame)?.strength.value);
      const hanging = clamp(positionGeometry.y.div(height).negate().add(0.5), 0, 1);
      const wave = sin(time.mul(2).add(positionGeometry.x.mul(4)).add(hanging.mul(3)));
      const side = outward ? sin(time.mul(1.3).add(hanging.mul(2))).mul(strength).mul(0.5).mul(hanging) : 0;
      this.positionNode = positionGeometry.add(vec3(side, 0, (outward ? wave.mul(0.5).add(0.5) : wave).mul(strength).mul(hanging)));
      return base();
    });
    mesh.onBeforeRender = () => { uniforms.time.value = performance.now() / 1000; }; // Render-order owner: no extra RAF or scene traversal.
    mesh.frustumCulled = false; // Shader displacement can extend beyond the undeformed plane's bounds.
  }

  function hash(value) {
    let result = 2166136261; // Stable FNV hash seeds independent surface choices across visits/save loads.
    for (const char of String(value)) result = Math.imul(result ^ char.charCodeAt(0), 16777619);
    return result >>> 0;
  }

  // One motif per surface type per ruin: every wall shares one pattern, every
  // pillar (false pillars included, so they still pass for real ones)
  // another, and so on. The mesh's own type name decides first, then its
  // ancestors' names/roles; anything else is its own repeated piece type.
  const SURFACE_CATEGORIES = [['pillar', /pillar|column/i], ['wall', /wall/i], ['pedestal', /pedestal|plinth/i], ['platform', /platform|dais|balcony/i]];
  function surfaceCategory(key, role) {
    for (const [name, pattern] of SURFACE_CATEGORIES) if (pattern.test(key)) return name;
    for (const [name, pattern] of SURFACE_CATEGORIES) if (pattern.test(role)) return name;
    return key || 'other';
  }

  function setRuinAwardTarget(visualRoot, owningRuinRoot) {
    if (visualRoot && owningRuinRoot) ruinAwardTargets.set(visualRoot, owningRuinRoot);
  }

  function decorateRuin(root, seed, special = null) {
    if (!root) return [];
    const catalog = [...(window.PatternLibrary?.getCatalog?.() || []), ...(window.RepoPatternLibrary?.listCached?.() || []).filter(entry=>entry.collectible)]; // Engravings grant exactly the reusable catalog motif rendered on the ruin.
    root.userData ||= {};
    if (root.userData.ruinPatternLoad === 'pending') return []; // Repeated decoration before PNG preload must not leak unrelated motifs.
    if (!window.RepoPatternLibrary?.listCached?.().length && window.RepoPatternLibrary?.load
      && root.userData.ruinPatternLoad !== 'pending' && root.userData.ruinPatternLoad !== 'empty') {
      root.userData.ruinPatternLoad = 'pending'; // Never choose an unrelated player motif before the Harlyao PNG catalog is ready.
      root.userData.ruinPatternSeed = seed;
      window.RepoPatternLibrary.load().then(() => {
        if (root.userData.ruinPatternLoad !== 'pending') return;
        root.userData.ruinPatternLoad = window.RepoPatternLibrary.listCached().length ? 'loaded' : 'empty';
        if (root.parent || root.isScene) window.FurniturePatternSurfaces?.decorateRuin?.(root,seed,special); // Re-enter the public Harlyao-filtered decorator once.
      }).catch(error => {root.userData.ruinPatternLoad = 'failed: ' + (error?.message || error);});
      return [];
    }
    const ids = new Set(), meshes = []; // Collect first so adding overlay children cannot extend traversal.
    const rules = window.RuinPatternSurfaceRules; // Optional per-piece enable/scale/atlas rules (docs/js/ruin-pattern-surface-rules.js).
    const types = new Map(), overlays = []; // Per repeated piece type, for the Dev Companion's live surface list.
    root.userData.ruinPatternSeed = seed; // Rule edits re-run decoration with the same deterministic choices.
    root.updateMatrixWorld?.(true); // Rules measure faces in world space (a sideways pillar's faces are short, not tall).
    root.traverse(node => { if (node.isMesh && !node.userData?.furniturePattern && !node.userData?.ruinNoPattern && !node.userData?.ruinEngraveDeferred && !node.userData?.ruinStoneSignalGlyph && node.name !== 'engraving-glyph-glow') meshes.push(node); }); // Wall-coffin lids and darkness never receive pattern atlases.
    for (let index = 0; index < meshes.length; index++) {
      const mesh = meshes[index];
      let node = mesh, role = ''; // Walk ancestors only once at generation to find renderer-owned structural semantics.
      while (node && node !== root) { role += ` ${node.name || ''} ${node.userData?.interiorRuinRole || ''} ${node.userData?.ruinFurnitureKey || ''}`; if (node.userData?.ruinInteriorWall) role += ' wall'; node = node.parent; }
      const ceiling=mesh.userData?.ruinCeilingPattern===true; // The explicit structural flag works even when decorating a single mesh root.
      const structural = ceiling || /wall|pillar|pedestal|platform/i.test(role) && !/seal|glyph|decal|fire|ceiling/i.test(mesh.name || '');
      const namedWall = !!special?.specialBoss && /wall/i.test(role) && !/seal|glyph|decal|fire|ceiling/i.test(mesh.name || ''); // Only the named tomb's walls glow with the guardian's own glyph. // Built-in eligibility when no rules module is loaded.
      const traditionWall = !namedWall && !!special?.tradition && !!special.patternId && /wall/i.test(role) && !/seal|glyph|decal|fire|ceiling/i.test(mesh.name || ''); // Ordinary ruins: the tradition's own glyph and lich colour on their walls, never a random catalog glyph.
      const thematicSurface = /wall|pillar|column|pedestal|plinth|platform|dais|balcony|furniture|obelisk|statue|door|plate|puzzle|table|chair|shelf|cabinet|chest|altar|brazier/i.test(role)
        && !/seal|glyph|decal|fire|ceiling|flame|light|rope|ladder/i.test(mesh.name || ''); // Use the ruin's tradition on actual decorative/puzzle stone, not functional signal decals.
      const ownGlyph = (ceiling || namedWall || traditionWall || thematicSurface) && !!special?.patternId; // The same Harlyao motif now covers eligible walls, pillars, furniture and puzzle masonry.
      if ((!rules && !structural) || !catalog.length) continue;
      for (const child of [...mesh.children]) if (child.userData?.furniturePattern?.mode === 'engraving') { mesh.remove(child); child.geometry?.dispose(); child.material?.map?.dispose(); child.material?.dispose(); } // Re-decoration (rule edits) starts clean, including types now switched off.
      const rule = rules?.resolve?.(mesh, root, structural) || null; // { key, label, context, enabled, scale, partScale, defaultScale, maxAtlasPx, minSurfaceTiles, tilePx }; every ruin mesh gets a type so the Dev Companion can list it.
      const type = rule ? (types.get(rule.key) || types.set(rule.key, { key: rule.key, label: rule.label, meshes: 0, overlays: 0, contexts: new Set(), classes: new Set(), nameExcluded: !!rule.nameExcluded, enabled: rule.enabled, scale: rule.scale, partScale: rule.partScale }).get(rule.key)) : null;
      if (type) { type.meshes++; if (rule.context) type.contexts.add(rule.context); for (const cls of rule.classes || []) type.classes.add(cls); }
      if (rule && !rule.enabled) continue;
      const authoredSlots = mesh.userData?.authoredPart?.patternSurfaces?.filter(record => record.mode === 'engraving'); // Explicit author slots replace the generic structural defaults.
      let templates;
      if (authoredSlots?.length) templates = authoredSlots;
      else if (rule?.sideRegions || rule?.topRegions || rule?.bottomRegions) { // Rules pick exact face regions: broad sides by default, tops/narrow faces only when enabled.
        templates = [];
        if (rule.sideRegions?.length) templates.push({slot:'sides',selector:'sides',mode:'engraving',random:true,allowRegions:rule.sideRegions});
        if (rule.topRegions?.length) templates.push({slot:'top',selector:'top',mode:'engraving',random:true,allowRegions:rule.topRegions});
        if (rule.bottomRegions?.length) templates.push({slot:'bottom',selector:'bottom',mode:'engraving',random:true,allowRegions:rule.bottomRegions});
      } else {
        const slots = ceiling ? ['bottom'] : /pedestal|platform/i.test(role) ? ['sides', 'top'] : ['sides']; // Bases and tops roll separately, alongside walls and pillars.
        templates = slots.map(slot => ({slot,selector:slot,mode:'engraving',random:true})); // No mutation of shared part recipes.
      }
      if (!templates.length) continue;
      const category = surfaceCategory(rule?.key || String(mesh.name || ''), role);
      const records = templates.map(template => {
        const slot = template.slot; // Sides and tops of one surface type roll separately.
        const entry = catalog[hash(`${seed}|${category}|${slot}`) % catalog.length]; // Stable per-ruin, per-surface-type selection.
        const patternId = ownGlyph && special.patternId ? special.patternId : template.random === false && template.patternId ? template.patternId : entry.id; // Completion grants the actual displayed motif.
        return { ...template, pattern: template.random === false ? template.pattern : null,
          patterns:template.random === false ? template.patterns : template.patterns?.length > 1 ? [resolvePattern({patternId}),template.patterns[1]] : null, // Keep seeded ruin primaries independent of the authored overpass snapshot.
          patternId, palette: ownGlyph ? [special.ink || '#ffd5a3', special.ink || '#ffd5a3'] : (template.palette || ['#b7a185', '#625447']), scale: template.scale || rule?.defaultScale || 1.5,
          glowColor:ownGlyph ? (special.ink || '#ffd5a3') : (template.glowColor || '#7cebc6'),
          glowIntensity:template.glowIntensity ?? (special?.specialBoss && ownGlyph ? 1.5 : ownGlyph ? 1.1 : .95),
          glowPulseDepth:template.glowPulseDepth ?? .14,
          ...(rule?.scale > 0 ? { scaleOverride: rule.scale } : {}), ...(rule ? { maxAtlasPx: rule.maxAtlasPx, minSurfaceTiles: template.allowRegions ? 0 : rule.minSurfaceTiles, tilePx: rule.tilePx } : {}) }; // Region-picked faces were size-checked in world space already.
      });
      const authored = mesh.userData?.authoredPart; // Piece JSON data for V50 repo pieces is preloaded by the rules module.
      applyPart(mesh, { ...authored, patternScale: authored?.patternScale ?? rule?.partScale, patternSurfaces: records });
      for (const child of mesh.children) if (child.userData?.furniturePattern?.mode === 'engraving') {
        ids.add(child.userData.furniturePattern.patternId); overlays.push(child); if (type) type.overlays++;
        if (namedWall && child.material) {
          child.userData.specialLichGlyphGlow = {id:special.patternId, ink:special.ink}; // The separate glyph pass glows; the wall itself keeps its stone PNG.
        }
      } // Only motifs actually shown are granted on completion.
    }
    root.userData.ruinPatternTypes = types;
    root.userData.ruinPatternOverlays = overlays;
    root.userData.ruinPatternIds = [...ids];
    const awardRoot=ruinAwardTargets.get(root); // Some shaft/wing glyph groups are separate visuals but grant to their owning playable ruin.
    if(awardRoot?.userData && awardRoot!==root)
      awardRoot.userData.ruinPatternIds=[...new Set([...(awardRoot.userData.ruinPatternIds||[]),...ids])];
    const carving = overlays.filter(item => item.userData?.furniturePattern?.status === 'loading').map(item => item.userData.patternSettled).filter(Boolean);
    if (carving.length) window.HobunjiLiveLoadingStatus?.track?.(Promise.race([Promise.all(carving), new Promise(resolve => setTimeout(resolve, CARVING_TRACK_MAX_MS))]), 'ruin engravings'); // The arrival loader stays up until the walls are carved (js/loading-screen-runtime.js settle gate).
    root.userData.ruinPatternGlow = {engraved:overlays.length, glowing:overlays.filter(item => !!item.userData?.engravingGlowMesh).length,
      pending:overlays.filter(item => item.userData?.furniturePattern?.status === 'loading').length}; // Inspect readiness via mobile diagnostics.
    return [...ids];
  }

  function unlockRuin(root) {
    const granted = []; // Only completion paths call this; entering/leaving normally cannot grant patterns.
    for (const id of root?.userData?.ruinPatternIds || []) if (window.PatternLibrary?.unlock?.(id)) granted.push(id);
    return granted;
  }

  function applyOverrides(root, overrides) {
    if (!root || !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return;
    root.userData.patternOverrides = overrides; // Cold-load authored visual adoption reapplies this same instance snapshot.
    const parts = []; // Snapshot avoids walking new overlays during the same pass.
    root.traverse(node => { if (node.userData?.authoredPart && overrides[node.userData.authoredPart.id]) parts.push(node); });
    for (const mesh of parts) {
      for (const child of [...mesh.children]) if (child.userData?.furniturePattern) {
        mesh.remove(child); child.geometry?.dispose(); child.material?.map?.dispose(); child.material?.dispose();
      }
      syncGlass(mesh);
      applyPart(mesh, { ...mesh.userData.authoredPart, patternSurfaces: overrides[mesh.userData.authoredPart.id] });
    }
  }

  async function editInstance(object, persist) {
    await window.AuthoredFurniture?.load?.(object.key); // Wait for the existing live visual upgrade before opening a cold-loaded rug/window.
    await window.RepoPatternLibrary?.load?.();
    const candidates = []; // Authored patterned slots and existing daylight panes are eligible.
    object.mesh?.traverse(node => {
      const part = node.userData?.authoredPart;
      if (part && (part.patternSurfaces?.length || /pane/i.test(part.name || ''))) candidates.push({ mesh: node, part });
    });
    if (!candidates.length) return false;
    const panel = document.createElement('div'); // Touch-sized controls share the player's unlocked/saved pattern library.
    panel.setAttribute('data-ctrl-panel', ''); // Lets controller navigation reach the surface dropdown and buttons.
    panel.style.cssText = 'position:fixed;inset:5% 3%;z-index:9400;background:#172126;color:white;padding:18px;overflow:auto;border:2px solid #b7a185;border-radius:12px;box-shadow:0 12px 40px #000b;display:flex;flex-direction:column;gap:12px;max-height:90dvh';
    panel.innerHTML = '<h2 style="margin:0">Furniture pattern</h2><p style="margin:0;color:#c6d0d2">Choose a surface, motif and dyes. Sliders are directly focusable with a controller.</p><section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px"><label>Surface <select data-part data-ctrl-default></select></label><label>Pattern <select data-pattern></select></label><label>Pattern tile size <input data-scale-range type="range" min="0.05" max="20" step="0.05" aria-label="Pattern tile size"></label><output data-scale-value aria-live="polite"></output><label>Base dye <input data-base type="color"></label><label>Pattern dye <input data-dye type="color"></label><label>Overpass dye <input data-overpass-ink type="color"></label><label><input data-solid type="checkbox">Solid color (no motif)</label></section><h3 style="margin:4px 0 0">Pattern placement</h3><p style="margin:0;color:#c6d0d2">Adjust each layer independently. Repeat controls whether the motif tiles or appears once.</p><button data-edit>Choose / draw pattern</button><button data-apply>Apply settings</button><button data-close data-ctrl-cancel>Close</button><details><summary>Pattern diagnostics</summary><pre data-debug style="white-space:pre-wrap;max-height:180px;overflow:auto"></pre></details>';
    const placement = placementControls(panel,panel.querySelector('[data-base]'),panel.querySelector('[data-dye]'),panel.querySelector('[data-overpass-ink]'), () => panel.querySelector('[data-pattern]').value === '__custom' ? '' : panel.querySelector('[data-pattern]').value, true);
    placement.addArrows(panel); // Wrap tile-size too, while respecting already-stepped pattern sliders.
    const find = name => panel.querySelector(`[data-${name}]`); // Dialog-scoped lookup avoids collisions with the furniture editor.
    candidates.forEach(({part}, index) => { const option = document.createElement('option'); option.value = index; option.textContent = part.name || part.id; find('part').appendChild(option); });
    const selected = () => candidates[Number(find('part').value) || 0]; // Selection is read at each action, never inferred from a global mesh name.
    const current = () => {
      const part = selected().part;
      return normalize(object.patternOverrides?.[part.id]?.[0] || part.patternSurfaces?.[0] || {slot:'stained-glass',mode:'glass',selector:'all',normal:[0,0,1],patternId:'diamond-ring',solid:true});
    };
    const refresh = () => { const record = current(); find('scale-range').value = record.scale; find('scale-value').textContent = `Tile size: ${record.scale.toFixed(2)}×`; find('base').value = record.palette[0]; find('dye').value = record.palette[1]; find('overpass-ink').value = record.palette[2] || record.palette[1]; find('solid').checked=!!record.solid;
      const catalog=window.PatternLibrary?.listAvailable?.() || []; // The placed instance retains its current authored pattern; new selections must be available to the player.
      const currentId=record.patternId || ((record.pattern || record.patterns?.[0])?'__custom':'');
      const currentEntry={id:currentId,name:catalog.find(entry=>entry.id===currentId)?.label || (currentId==='__custom'?'Custom pattern':'Current pattern')};
      find('pattern').replaceChildren();const ids=new Set();for(const entry of [currentEntry,...catalog])if(entry.id&&!ids.has(entry.id)){ids.add(entry.id);find('pattern').add(new Option(entry.name||entry.label||entry.id,entry.id));}
      find('pattern').value=currentId;placement.refresh(record);find('debug').textContent = JSON.stringify(debug(object.mesh), null, 2); };
    const settings = () => {
      const record=placement.read(current());
      return normalize({...record,solid:find('solid').checked,scale:find('scale-range').value,palette:[find('base').value,find('dye').value,find('overpass-ink').value]});
    };
    const save = record => {
      const overrides = {...object.patternOverrides, [selected().part.id]: [record]}; // Per-instance only; does not edit shared furniture definitions.
      object.patternOverrides = overrides;
      applyOverrides(object.mesh, overrides); persist?.(overrides); refresh();
    };
    panel.querySelector('[data-overpass]').onchange = () => { if(panel.querySelector('[data-overpass]').value)find('solid').checked=false; }; // Adding an overpass enables patterned glass.
    window.GameChoicePalette?.bindPattern(find('pattern'),{title:'Furniture pattern',getPattern:id=>id==='__custom'||id===current().patternId?current().patterns?.[0]||resolvePattern(current()):window.PatternLibrary?.getById?.(id)});
    find('pattern').onchange = () => { find('solid').checked=false; placement.primaryChanged(); }; // Choosing a motif switches plain glass back to patterned glass.
    find('part').onchange = refresh; find('scale-range').addEventListener('input', () => { find('scale-value').textContent = `Tile size: ${Number(find('scale-range').value).toFixed(2)}×`; }); find('close').onclick = () => panel.remove();
    find('apply').onclick = () => save(settings());
    find('edit').onclick = async () => {
      const record = {...settings(),solid:false}; // Preview and save use the same record and shared compositor.
      const initialPattern = await editablePattern(record); // Existing repo/custom ink appears when reopening a placed pattern.
      window.PatternAuthoring?.openEditor?.({ title:'Furniture pattern',initialPattern,
        library:{list:()=>window.PatternLibrary?.listAvailable?.() || [],get:id=>window.PatternLibrary?.getById?.(id),save:(label,data)=>window.PatternLibrary?.saveToLibrary?.(label,data),remove:id=>window.PatternLibrary?.removeSaved?.(id)},
        renderPreview:pattern=>renderTile(record,pattern),onSave:async (pattern,id)=>{const snapshot=await editablePattern({pattern});save({...record,patternId:id || null,pattern:snapshot,patterns:[snapshot,...(record.patterns || []).slice(1)]});} });
    };
    document.body.appendChild(panel); refresh();
    return true;
  }

  function debug(root) {
    const records = []; // On-demand only; Pixel Probe and editor readout share this exact snapshot.
    root?.traverse?.(node => { if (node.userData?.furniturePattern) records.push({ ...node.userData.furniturePattern, mesh: node.name }); });
    return records;
  }

  window.FurniturePatternSurfaces = { surfaceCategory, regionKey, normalize, resolvePattern, editablePattern, placedPatterns, placementControls, renderTile, surfaceGeometry, applyPart, mergeEngravings, attachStoneSignal, createStoneSignalBatch, setRuinAwardTarget, setGlowState, decorateRuin, unlockRuin, applyOverrides, editInstance, debug, hash };
})();
