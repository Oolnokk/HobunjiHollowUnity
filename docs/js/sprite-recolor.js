// Sprite recolor utility for authored item/object PNGs. Keyed liquid fills
// replace hue+saturation while retaining each pixel's painted HSV value and
// alpha; direct whole-sprite fills retain the animal shade-fill method.
// Three modes:
//   - "keyed": only pixels whose hue is near the placeholder green get
//     recolored, regardless of their saturation or value. Everything else
//     (glass, cork, outline...) is untouched.
//     Used by jar_liquid.png / bottle_potion.png / bottle_wine.png, whose
//     placeholder liquid fill uses exactly #9ED775 (highlight) and #698F4E
//     (shadow) plus antialiased blends between them.
//   - "dual-keyed:<rrggbb>": independently recolors the ordinary green key
//     above and the throwing-flask yellow key (#E6DD2C / #C09C09). The first
//     target comes from targetHex; the second target is encoded in the mode.
//   - "direct": every non-transparent pixel is recolored. Used by
//     pile_dew.png / cheese.png, whose entire sprite is the "thing" being
//     recolored — no separate container/outline region to preserve.
(() => {
  "use strict";

  const DEFAULT_KEY_A = [0x9E, 0xD7, 0x75];
  const DEFAULT_KEY_B = [0x69, 0x8F, 0x4E];
  const SECONDARY_KEY_A = [0xE6, 0xDD, 0x2C]; // Used by throwing_flask.png's highlighted Afflict-color region.
  const SECONDARY_KEY_B = [0xC0, 0x9C, 0x09]; // Used by throwing_flask.png's shaded Afflict-color region.
  const KEY_HUE_TOLERANCE = 35;
  const DUAL_KEY_MODE_PREFIX = 'dual-keyed:'; // Used to carry a second tint through existing spriteMode call sites.
  const MUSHROOM_CAP_KEY = [0x6B, 0x86, 0x6B]; // Actual uploaded mushroom.png cap pigment; #99BF99 highlight shares its green hue.
  const MUSHROOM_CAP_HUE_TOLERANCE = 20; // Narrow green-only key; the pale ivory stalk and dark ink must never be recolored.
  const MUSHROOM_RUNTIME_MAX_EDGE = 128; // Shared mushroom world cards and small Pack icons need at most 128 source pixels, not the 378px uploaded master.

  function colorFillApi() {
    const api = window.ColorFill;
    if (!api) throw new Error('ColorFill must load before sprite-recolor.js');
    return api;
  }

  function relativeLuminance(r, g, b) { return colorFillApi().relativeLuminance(r, g, b); }
  function rgbToHsv(r, g, b) { return colorFillApi().rgbToHsv(r, g, b); }
  function hsvToRgb(h, s, v) { return colorFillApi().hsvToRgb(h, s, v); }
  function hueDistance(a, b) { return colorFillApi().hueDistance(a, b); }

  function shadeFillConfig() {
    return colorFillApi().shadeFillConfig();
  }

  function directShadeFillPixels(data, targetRgb, predicateOrOptions = null) {
    return colorFillApi().shadeFillPixels(data, targetRgb, predicateOrOptions);
  }

  function secondaryTargetFromMode(mode, opts) {
    const explicitTarget = Number(opts?.secondaryTargetHex); // Used by direct/test callers that do not encode the second tint in spriteMode.
    if (Number.isFinite(explicitTarget)) return explicitTarget & 0xFFFFFF;
    const match = new RegExp(`^${DUAL_KEY_MODE_PREFIX}([0-9a-f]{6})$`, 'i').exec(String(mode || '')); // Used to decode item-definition spriteMode metadata.
    return match ? Number.parseInt(match[1], 16) : null;
  }

  function recolorDualKeyedPixels(data, primaryTargetHex, secondaryTargetHex, opts) {
    const primaryKeyColors = opts?.keyColors || [DEFAULT_KEY_A, DEFAULT_KEY_B]; // Used to recognize the ordinary bottle-liquid region.
    const secondaryKeyColors = opts?.secondaryKeyColors || [SECONDARY_KEY_A, SECONDARY_KEY_B]; // Used to recognize the throwing-flask Afflict region.
    const hueTolerance = Number.isFinite(Number(opts?.hueTolerance)) ? Number(opts.hueTolerance) : KEY_HUE_TOLERANCE; // Shared boundary tolerance for both authored key families.
    const primaryTarget = rgbToHsv((primaryTargetHex >> 16) & 255, (primaryTargetHex >> 8) & 255, primaryTargetHex & 255); // Used for the ordinary keyed region.
    const secondaryTarget = rgbToHsv((secondaryTargetHex >> 16) & 255, (secondaryTargetHex >> 8) & 255, secondaryTargetHex & 255); // Used for the Afflict keyed region.
    const primaryHues = primaryKeyColors.map(color => rgbToHsv(...color).h); // Used to classify antialiased green-key pixels by nearest authored hue.
    const secondaryHues = secondaryKeyColors.map(color => rgbToHsv(...color).h); // Used to classify antialiased yellow-key pixels by nearest authored hue.

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const source = rgbToHsv(data[i], data[i + 1], data[i + 2]); // Used to preserve the source pixel's painted value while selecting a key family.
      const primaryDistance = Math.min(...primaryHues.map(hue => hueDistance(source.h, hue))); // Used to prevent the nearby yellow key from bleeding into the green key.
      const secondaryDistance = Math.min(...secondaryHues.map(hue => hueDistance(source.h, hue))); // Used to prevent the nearby green key from bleeding into the yellow key.
      if (Math.min(primaryDistance, secondaryDistance) > hueTolerance) continue;
      const target = secondaryDistance < primaryDistance ? secondaryTarget : primaryTarget; // Used to give overlapping antialias hues to the nearest authored key family.
      const [r, g, b] = hsvToRgb(target.h, target.s, source.v); // Used to retain authored highlight/shadow value in the chosen target hue.
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
    }
  }

  function recolorImageData(data, targetHex, mode, opts) {
    const tr = (targetHex >> 16) & 255, tg = (targetHex >> 8) & 255, tb = targetHex & 255;
    if (String(mode || '').startsWith('dual-keyed')) {
      const secondaryTargetHex = secondaryTargetFromMode(mode, opts); // Used to recolor throwing_flask.png's second authored liquid region.
      if (secondaryTargetHex == null) throw new Error('dual-keyed sprite recolor requires a secondary target color');
      recolorDualKeyedPixels(data, targetHex, secondaryTargetHex, opts);
      return;
    }
    if (mode === 'mushroom') {
      const capHue = rgbToHsv(...MUSHROOM_CAP_KEY).h; // Stable authored cap hue; shared by world plants and inventory icons.
      const target = rgbToHsv(tr, tg, tb); // Species-specific cap dye with original pixel brightness retained.
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        const source = rgbToHsv(data[i], data[i + 1], data[i + 2]);
        if (source.s < 0.14 || hueDistance(source.h, capHue) > MUSHROOM_CAP_HUE_TOLERANCE) continue; // The actual light cap highlight has only ~0.199 saturation; preserve low-saturation ivory and ink.
        const [r, g, b] = hsvToRgb(target.h, target.s, source.v);
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
      }
      return;
    }
    if (mode === 'keyed') {
      const keyColor = opts?.keyColors?.[0] || DEFAULT_KEY_A;
      const keyHue = Number.isFinite(Number(opts?.keyHue)) ? Number(opts.keyHue) : rgbToHsv(...keyColor).h;
      const hueTolerance = Number.isFinite(Number(opts?.hueTolerance)) ? Number(opts.hueTolerance) : KEY_HUE_TOLERANCE;
      const target = rgbToHsv(tr, tg, tb);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        const source = rgbToHsv(data[i], data[i + 1], data[i + 2]);
        if (hueDistance(source.h, keyHue) > hueTolerance) continue;
        const [r, g, b] = hsvToRgb(target.h, target.s, source.v);
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
      }
      return;
    }

    directShadeFillPixels(data, [tr, tg, tb], null);
  }

  // Metal ore presentation (inventory ore.png and the in-world ore rock PNGs):
  // crush the authored two-tone shading far apart and paint hard diagonal
  // glints plus one sparkle. Ink outlines and alpha are left untouched.
  const METAL_SHINE = { ink: 0.08, shadow: 0.42, lit: 1.3 };
  function applyMetalShineData(data, width, height) {
    const lum = i => (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    const values = [];
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 8 && lum(i) > METAL_SHINE.ink) values.push(lum(i));
    if (!values.length) return data;
    values.sort((a, b) => a - b);
    const low = values[Math.floor((values.length - 1) * 0.05)], span = Math.max(0.02, values[Math.floor((values.length - 1) * 0.95)] - low);
    const clamp01 = v => Math.max(0, Math.min(1, v));
    const band = (u, centre, half) => clamp01((half - Math.abs(u - centre)) / 0.012 + 0.5); // Hard toon edge, lightly feathered.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (data[i + 3] === 0 || lum(i) <= METAL_SHINE.ink) continue;
        let t = clamp01((lum(i) - low) / span);
        t = t * t * (3 - 2 * t);
        const nx = x / width, ny = y / height, u = (nx + ny) / 2;
        const streak = Math.max(band(u, 0.36, 0.045), band(u, 0.46, 0.016)) * (0.35 + 0.5 * t);
        const dx = Math.abs(nx - 0.32), dy = Math.abs(ny - 0.3);
        const star = clamp01(1 - (Math.sqrt(dx) + Math.sqrt(dy)) / Math.sqrt(0.11)); // Four-point sparkle.
        const white = Math.max(streak, clamp01(star * 2.5), 0.22 * t * t);
        const peak = Math.max(1, data[i], data[i + 1], data[i + 2]);
        // Pale metals stop short of white so their glints still read against the face.
        const gain = Math.min(232 / peak, METAL_SHINE.shadow + (METAL_SHINE.lit - METAL_SHINE.shadow) * t);
        for (let c = 0; c < 3; c++) {
          const v = Math.min(255, data[i + c] * gain);
          data[i + c] = Math.round(v + (255 - v) * white);
        }
      }
    }
    return data;
  }

  // Returns a shined copy; the source canvas may be a shared recolor cache entry.
  function applyMetalShine(source) {
    const width = source?.naturalWidth || source?.width, height = source?.naturalHeight || source?.height;
    if (!width || !height || typeof document === 'undefined') return source;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return source;
    ctx.drawImage(source, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    applyMetalShineData(pixels.data, width, height);
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  }

  const PIXEL_CHUNK_BYTES = 4096*4; // Bound the cooperative fallback's inner loops.
  const canvasJob = fn => window.PixelWorkYield?.runCanvasJob ? window.PixelWorkYield.runCanvasJob(fn) : fn();

  async function recolorAsync(data,targetHex,mode,opts,priority=0) {
    // Tools without the runtime budget keep their original synchronous math.
    const budget=window.PixelWorkYield;
    if(!budget?.processPixels){recolorImageData(data,targetHex,mode,opts);return;}
    const config=shadeFillConfig(); // Snapshot the actual caller config for worker and fallback.
    await budget.processPixels('sprite',data,{targetHex,mode,opts,config},async()=>{
      const direct=mode!=='keyed'&&mode!=='mushroom'&&!String(mode||'').startsWith('dual-keyed');
      let reference=null;
      if(direct){
        // ColorFill's global peak must be computed before modifying any pixels.
        // A neutral fallback of 1 is a sentinel: eligible non-white RGB cannot
        // have perceptual luminance 1. Thus black-only chunks cannot raise the
        // reference of a different chunk, even for near-black authored art.
        const sampleConfig={...config,neutralLuminance:1};
        let peak=0,count=0;
        for(let i=0;i<data.length;i+=PIXEL_CHUNK_BYTES){
          const ref=colorFillApi().createShadeReference(data.subarray(i,i+PIXEL_CHUNK_BYTES),null,{config:sampleConfig});
          count+=ref.count;if(ref.baseValue!==1)peak=Math.max(peak,ref.baseValue);
          await budget.maybeYield(priority);
        }
        const value=peak>0?peak:Math.max(1/255,Number(config.neutralLuminance)||.55);
        reference={baseValue:value,peakLuminance:value,count,config};
      }
      const rgb=[(targetHex>>16)&255,(targetHex>>8)&255,targetHex&255];
      for(let i=0;i<data.length;i+=PIXEL_CHUNK_BYTES){
        const chunk=data.subarray(i,i+PIXEL_CHUNK_BYTES);
        if(direct)colorFillApi().shadeFillPixels(chunk,rgb,{shadeReference:reference});
        else recolorImageData(chunk,targetHex,mode,opts);
        await budget.maybeYield(priority);
      }
    },{priority});
  }

  const _imgCache = new Map();
  const _canvasCache = new Map();

  function loadImage(spritePath) {
    let img = _imgCache.get(spritePath);
    if (img) return img.__loadPromise || Promise.resolve(img);
    img = new Image();
    // decode() before resolving: the job's first drawImage would otherwise decode the whole PNG on the main thread (35-80 ms tasks).
    const p=new Promise((resolve,reject)=>{ img.onload=()=>resolve(img.decode ? img.decode().then(()=>img,()=>img) : img); img.onerror=()=>{ if (_imgCache.get(spritePath) === img) _imgCache.delete(spritePath); reject(new Error('Failed to load recolorable sprite '+spritePath)); }; });
    img.crossOrigin='anonymous';
    img.__loadPromise=p;
    img.src=spritePath;
    _imgCache.set(spritePath,img);
    return p;
  }

  // Paint separate layers instead of hue-keying the combined sprite; paper and binding
  // share coordinates but receive independent colors before they are composited.
  async function tintLayer(image, tint, priority=0) {
    const canvas = document.createElement('canvas'); // Shared-size tint buffer for layered authored icons.
    canvas.width = image.naturalWidth || image.width;
    canvas.height = image.naturalHeight || image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }); // CPU-backed: read back at once, no GPU readback stall.
    if (!ctx || !canvas.width || !canvas.height) throw new Error('Sprite layer has no usable image pixels');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    await recolorAsync(pixels.data, tint, 'direct',undefined,priority);
    await window.PixelWorkYield?.maybeYield?.(priority);
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  }

  function getCompositeCanvas(spritePath, targetHex, mode) {
    const binding = /^layered-scroll:([0-9a-f]{6})$/i.exec(mode); // UI slot color encoded in the item's spriteMode.
    const isSheen = mode === 'direct-sheen'; // Optional iridescence on bright Koma and comparable powders.
    if (!binding && !isSheen) return null;
    const key = 'shared-color-fill-v2|' + spritePath + '|' + mode + '|' + targetHex;
    if (_canvasCache.has(key)) return Promise.resolve(_canvasCache.get(key));
    const overlayPath = binding ? 'assets/objectsprites/scroll_binding.png' : 'assets/objectsprites/iridescent_sheen.png';
    const pending = Promise.all([loadImage(spritePath), loadImage(overlayPath)]).then(([baseImage, overlayImage]) => canvasJob(async(priority=0)=>{
      const painted = await tintLayer(baseImage, targetHex,priority); // Scroll paper or solid powder body: color never leaks onto the second layer.
      const ctx = painted.getContext('2d');
      if (binding) {
        const color = parseInt(binding[1], 16); // Exact canonical melee action-slot tint.
        const ribbon = await tintLayer(overlayImage, color,priority);
        ctx.drawImage(ribbon, 0, 0, painted.width, painted.height);
      } else {
        ctx.save();
        ctx.globalCompositeOperation = 'source-atop'; // Sheen only colors the nontransparent object, never its transparent bounding rectangle.
        ctx.globalAlpha = 0.34;
        ctx.drawImage(overlayImage, 0, 0, painted.width, painted.height);
        ctx.restore();
      }
      window.__farmLog?.('[sprite-recolor] layered ' + spritePath + ' mode=' + mode, 'items');
      _canvasCache.set(key, painted);
      return painted;
    })).catch(error => {
      if (_canvasCache.get(key) === pending) _canvasCache.delete(key); // A temporary missing asset must be retryable on mobile.
      throw error;
    });
    _canvasCache.set(key, pending); // Share in-flight canvas work across Pack, HUD and held-item rendering.
    return pending;
  }

  function recolorOptionsKey(opts) {
    if (!opts) return ''; // Common Pack/HUD calls use authored defaults and need no option serialization.
    const fields = ['keyColors', 'secondaryKeyColors', 'keyHue', 'hueTolerance', 'secondaryTargetHex']; // Every current pixel-changing recolorImageData override.
    const values = fields.map(name => Object.prototype.hasOwnProperty.call(opts, name) ? opts[name] : '__default__'); // Absent overrides must differ from explicit null (which Number() treats as zero).
    return '|opts:' + JSON.stringify(values);
  }

  function getRecoloredCanvas(spritePath, targetHex, mode, opts) {
    const composite = getCompositeCanvas(spritePath, targetHex, mode); // Separate scroll paper/binding and iridescent powder modes.
    if (composite) return composite;
    if (typeof mode === 'string' && mode.startsWith('fish:') && window.FishCatalog?.getRecoloredCanvas) return window.FishCatalog.getRecoloredCanvas(spritePath, mode.slice(5));
    const cacheKey='shared-color-fill-v2|'+spritePath+'|'+mode+'|'+targetHex+recolorOptionsKey(opts); // Different keyed hues/secondary masks cannot reuse another request's pixels.
    const cached=_canvasCache.get(cacheKey);
    if(cached)return Promise.resolve(cached);
    const pending = loadImage(spritePath).then(img=>canvasJob(async(priority=0)=>{
      const canvas=document.createElement('canvas');
      const sourceWidth=img.naturalWidth, sourceHeight=img.naturalHeight; // User PNG dimensions remain unchanged on disk.
      const mushroomScale = mode === 'mushroom' ? Math.min(1, MUSHROOM_RUNTIME_MAX_EDGE / Math.max(sourceWidth, sourceHeight)) : 1; // Restricts only small mushroom renders, never other sprite families.
      canvas.width=Math.max(1,Math.round(sourceWidth*mushroomScale));
      canvas.height=Math.max(1,Math.round(sourceHeight*mushroomScale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true}); // CPU-backed: read back at once, no GPU readback stall.
      if (mushroomScale < 1) {
        ctx.imageSmoothingEnabled=true;
        ctx.imageSmoothingQuality='high'; // Retain the user's antialiased outline when sampling down to an on-screen sprite.
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
      } else ctx.drawImage(img,0,0);
      const imageData=ctx.getImageData(0,0,canvas.width,canvas.height);
      await recolorAsync(imageData.data,targetHex,mode,opts,priority);
      await window.PixelWorkYield?.maybeYield?.(priority);
      if (mode === 'direct-shine') applyMetalShineData(imageData.data, canvas.width, canvas.height); // Metal ore icons.
      ctx.putImageData(imageData,0,0);
      const fillLabel = mode === 'mushroom' ? 'mushroom-cap hue-key/value-fill' : String(mode || '').startsWith('dual-keyed') ? 'dual hue-key/value-fill' : mode === 'keyed' ? 'hue-key/value-fill' : 'animal shade-fill'; // Used by mobile/debug logs to identify the active recolor path.
      window.__farmLog?.(`[sprite-recolor] ${fillLabel} ${spritePath} -> #${targetHex.toString(16).padStart(6,'0')}`,'items');
      _canvasCache.set(cacheKey,canvas); return canvas;
    })).catch(error=>{
      if (_canvasCache.get(cacheKey) === pending) _canvasCache.delete(cacheKey); // Retry a failed render on the next Pack/HUD request.
      throw error;
    });
    _canvasCache.set(cacheKey,pending); // Share one in-flight pixel pass across Pack, HUD, arch and held sprite requests.
    return pending;
  }

  const iconEncodes = new WeakMap(); // Immutable resolved icon canvas -> one shared PNG URL promise, weakly owned by the existing canvas cache.
  const iconEncodeStats = { started: 0, shared: 0, async: 0, fallback: 0, failed: 0 }; // Read only by diagnostics.
  function iconUrlForCanvas(canvas) {
    const cached = iconEncodes.get(canvas);
    if (cached) { iconEncodeStats.shared++; return cached; }
    iconEncodeStats.started++;
    const pending = Promise.resolve().then(() => {
      // Preserve the full PNG and alpha. toBlob encodes asynchronously; FileReader
      // keeps the existing durable data-URL contract without a blob URL lifetime.
      if (typeof canvas.toBlob === 'function' && typeof FileReader === 'function') {
        iconEncodeStats.async++;
        return new Promise((resolve, reject) => {
          canvas.toBlob(blob => {
            if (!blob) { reject(new Error('Icon PNG encoding failed')); return; }
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('Icon PNG read failed'));
            reader.onabort = () => reject(new Error('Icon PNG read aborted'));
            try { reader.readAsDataURL(blob); } catch (error) { reject(error); }
          }, 'image/png');
        });
      }
      iconEncodeStats.fallback++;
      return canvas.toDataURL('image/png'); // Older standalone tools/test hosts; still encode only once per canvas.
    }).catch(error => {
      iconEncodeStats.failed++;
      if (iconEncodes.get(canvas) === pending) iconEncodes.delete(canvas);
      throw error;
    });
    iconEncodes.set(canvas, pending);
    return pending;
  }

  function parserOrderedScript(filename,datasetKey,version,alreadyLoaded){
    if(typeof document==='undefined'||alreadyLoaded?.()||document.querySelector(`script[data-${datasetKey}]`))return;
    const ownSrc=document.currentScript?.src;
    const src=ownSrc?new URL(`${filename}?v=${version}`,ownSrc).href:`js/${filename}?v=${version}`;
    if(document.readyState==='loading'){document.write(`<script src="${src}" data-${datasetKey}="true"></script>`);return;}
    const script=document.createElement('script'); script.src=src;
    script.dataset[datasetKey.replace(/-([a-z])/g,(_,ch)=>ch.toUpperCase())]='true';
    script.onerror=()=>console.warn(`[sprite-recolor] failed to load ${filename}`);
    document.head.appendChild(script);
  }

  function loadFishCatalogForGame(){
    if(typeof document==='undefined'||!document.getElementById('fishingOverlay'))return;
    parserOrderedScript('fish-catalog.js','fish-catalog','20261210sw01d1',()=>!!window.FishCatalog);
  }
  function loadFishingEventsForGame(){
    if(typeof document==='undefined'||!document.getElementById('fishingOverlay'))return;
    parserOrderedScript('fishing-events.js','fishing-events','20261219h456f028');
  }
  function loadAmphibiousFishingForGame(){
    if(typeof document==='undefined'||!document.getElementById('fishingOverlay'))return;
    parserOrderedScript('amphibious-fishing.js','amphibious-fishing','20261214constitutionAudit2',()=>!!window.AmphibiousFishing);
    parserOrderedScript('amphibious-fish-corpse-cleanup.js','amphibious-corpse-cleanup','20260826a');
    parserOrderedScript('fishing-presentation-debug.js','fishing-presentation-debug','20261115fishStyleCounters1',()=>!!window.FishingPresentationDebug);
  }

  window.SpriteRecolor={getRecoloredCanvas,applyMetalShine,applyMetalShineData,iconUrlForCanvas,iconEncodeStats:()=>({...iconEncodeStats}),recolorImageData,recolorAsync,directShadeFillPixels,relativeLuminance,shadeFillConfig,DEFAULT_KEY_A,DEFAULT_KEY_B,SECONDARY_KEY_A,SECONDARY_KEY_B,KEY_HUE_TOLERANCE,DUAL_KEY_MODE_PREFIX,MUSHROOM_CAP_KEY};
  loadFishCatalogForGame();
  loadFishingEventsForGame();
  loadAmphibiousFishingForGame();
})();
