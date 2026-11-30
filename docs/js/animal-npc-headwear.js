// Reusable animal-NPC headwear compositor.
//
// Two fit models share one attachment record (docs/tools/animal-head-rig → Hats tab):
//  * `fit: 'head-frame'` (current): every portrait hat is authored on the same 234x173 canvas
//    around a standard head (STANDARD_HEAD), so a hat keeps its authored proportion to the head
//    (a headband hugs it, a kasa is ~2x as wide). The attachment only says where the animal's
//    brow is, how wide the animal's head is, and how to warp the hat to follow it. Front and back
//    layers share that one canvas, so they stay registered; back layers are drawn behind the animal.
//  * legacy (no `fit`): each layer is cropped to its own opaque art and scaled to `width`. Kept
//    so previously saved records and browser previews still render.
(() => {
  'use strict';

  const SCRIPT_URL = typeof document !== 'undefined' ? (document.currentScript?.src || '') : '';
  const DOCS_BASE = SCRIPT_URL ? new URL('../', SCRIPT_URL).href : './';
  const ASSET_BASE = new URL('assets/', DOCS_BASE).href;
  const CONFIG_BASE = new URL('config/', DOCS_BASE).href;
  const BESTIARY_URL = new URL('config/creatures/hobunji-creature-bestiary.json', DOCS_BASE).href;
  const PREVIEW_STORAGE_KEY = 'hobunji_animal_head_rigs_v1'; // Complete neck-rig previews, never used for hat-only data.
  const HAT_PREVIEW_STORAGE_KEY = 'hobunji_animal_hat_fits_v1'; // Independent hat authoring previews; cannot override head deformation.
  const DEFAULT_ATTACHMENT = Object.freeze({
    enabled: true,
    coordinateSpace: 'sprite-normalized-top-left',
    anchor: Object.freeze({ x: 0.5, y: 0.2 }),
    width: 0.34,
    heightScale: 1, // Species-specific vertical hat deformation; 1 preserves existing artwork proportions.
    skewXDeg: 0, // Species-specific horizontal shear in degrees, evaluated around the hat's art anchor.
    rotationDeg: 0,
    flipX: false,
    artAnchor: Object.freeze({ x: 0.5, y: 0.86 }),
  });
  // Every portrait hat layer is drawn on this canvas, around the same standard head: the
  // headband / circlet / crown wrap a ~70px-wide head whose brow centre is at (123.5, 67).
  const HAT_CANVAS = Object.freeze({ width: 234, height: 173 });
  const STANDARD_HEAD = Object.freeze({ width: 70, brow: Object.freeze({ x: 123.5 / 234, y: 67 / 173 }) });
  const WARP_HALF_WIDTH = 80; // Hat-canvas px from the brow where bend/taper reach t = ±1 (about a wide kasa's half width).
  const DEFAULT_HEAD_FRAME_ATTACHMENT = Object.freeze({
    enabled: true,
    coordinateSpace: 'sprite-normalized-top-left',
    fit: 'head-frame',
    anchor: Object.freeze({ x: 0.3, y: 0.3 }), // Where the standard head's brow centre lands on the sprite.
    headWidth: 0.16, // Sprite widths the standard head's 70px spans, i.e. how wide this animal's head is at the hat line.
    heightScale: 1,
    skewXDeg: 0,
    skewYDeg: 0, // Vertical shear: lifts one side of the hat relative to the other without tilting its verticals.
    bend: 0, // Hat-canvas px the hat's left/right edges drop (+) or rise (-) relative to the brow, quadratically: wraps a rounded skull.
    taper: 0, // Vertical scale change toward the right (+) or left (-) edge: perspective for a head seen at an angle.
    rotationDeg: 0,
    flipX: false,
    artAnchor: Object.freeze({ x: STANDARD_HEAD.brow.x, y: STANDARD_HEAD.brow.y }),
  });
  // Hats the player cannot obtain in game are not fitted to animals and are not offered for them.
  const NOT_FOR_ANIMALS = Object.freeze(new Set(['citywatch_helmet']));

  let cosmeticsPromise = null; // Reuses NpcAvatarPreview's already-cached portrait cosmetics when available.
  let bestiaryPromise = null; // Creature records provide optional authored hatAttachment data.
  const imageCache = new Map(); // Hat PNG image requests reused across NPC redraws.
  const cropCache = new Map(); // Opaque-bound crops reused across hat layers and NPCs.
  const rectCache = new Map(); // Opaque bounds (image px) of whole head-frame hat layers, for portrait framing.
  const debugState = { lastKind: null, lastHatId: null, lastAttachmentSource: null, lastError: null };

  const clamp = (value, min = 0, max = 1) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : min;
  };
  const normalizeKind = kind => String(kind || '').trim().toLowerCase().replace(/_/g, '-');

  function headRigForKind(kind) {
    const normalized = normalizeKind(kind);
    return window.HobunjiAnimalHeadRigSpecies?.ANIMAL_HEAD_RIGS?.[normalized]
      || window.CreatureGeneticsRender?.headRigForKind?.(normalized)
      || window.CreatureGeneticsRender?.ANIMAL_HEAD_RIGS?.[normalized]
      || null;
  }

  function previewRigForKind(kind) {
    if (typeof localStorage === 'undefined') return null;
    try {
      const parsed = JSON.parse(localStorage.getItem(PREVIEW_STORAGE_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed[normalizeKind(kind)] || null : null;
    } catch (_) { return null; }
  }

  function previewHatForKind(kind) {
    if (typeof localStorage === 'undefined') return null;
    try {
      const parsed = JSON.parse(localStorage.getItem(HAT_PREVIEW_STORAGE_KEY) || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const id = normalizeKind(kind);
      const base = normalizeKind(window.HobunjiAnimalHeadRigSpecies?.baseSpeciesFor?.(id) || id); // Den-Mothers and sprite-equivalent variants inherit base-species hats.
      if (Object.prototype.hasOwnProperty.call(parsed, id)) return parsed[id];
      return Object.prototype.hasOwnProperty.call(parsed, base) ? parsed[base] : null;
    } catch (_) { return null; }
  }

  function decodeWeightMap(weightMap) {
    if (!weightMap?.width || !weightMap?.height || !Array.isArray(weightMap.data)) return null;
    const width = Math.max(1, Math.round(Number(weightMap.width) || 1));
    const height = Math.max(1, Math.round(Number(weightMap.height) || 1));
    const values = new Uint16Array(width * height);
    const unset = Number.isFinite(Number(weightMap.unsetValue)) ? Number(weightMap.unsetValue) : 256;
    values.fill(unset);
    if (weightMap.encoding === 'rle-u9') {
      let cursor = 0;
      for (let i = 0; i + 1 < weightMap.data.length && cursor < values.length; i += 2) {
        const run = Math.max(0, Math.round(Number(weightMap.data[i]) || 0));
        const value = Math.max(0, Math.min(256, Math.round(Number(weightMap.data[i + 1]) || 0)));
        const end = Math.min(values.length, cursor + run);
        values.fill(value, cursor, end);
        cursor = end;
      }
    } else {
      for (let i = 0; i < values.length && i < weightMap.data.length; i += 1) {
        values[i] = Math.max(0, Math.min(256, Math.round(Number(weightMap.data[i]) || 0)));
      }
    }
    return { width, height, values, unset };
  }

  // Rough starting fit for a species nobody has fitted yet: head-frame model, placed from the painted Head region.
  function deriveAttachmentFromHeadRig(rig) {
    const legacy = deriveLegacyAttachment(rig);
    const decoded = decodeWeightMap(rig?.weightMap);
    let headWidth = DEFAULT_HEAD_FRAME_ATTACHMENT.headWidth;
    if (decoded) {
      let minX = decoded.width, maxX = -1;
      for (let y = 0; y < decoded.height; y += 1) {
        for (let x = 0; x < decoded.width; x += 1) {
          const value = decoded.values[y * decoded.width + x];
          if (value === decoded.unset || value < 128) continue;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        }
      }
      if (maxX >= minX) headWidth = clamp((maxX - minX + 1) / decoded.width * 0.5, 0.04, 0.5);
    }
    return {
      ...DEFAULT_HEAD_FRAME_ATTACHMENT,
      anchor: { x: legacy.anchor.x, y: clamp(legacy.anchor.y + 0.12) },
      headWidth,
      artAnchor: { ...DEFAULT_HEAD_FRAME_ATTACHMENT.artAnchor },
    };
  }

  function deriveLegacyAttachment(rig) {
    const decoded = decodeWeightMap(rig?.weightMap);
    if (decoded) {
      let minX = decoded.width, minY = decoded.height, maxX = -1, maxY = -1;
      for (let y = 0; y < decoded.height; y += 1) {
        for (let x = 0; x < decoded.width; x += 1) {
          const value = decoded.values[y * decoded.width + x];
          if (value === decoded.unset || value < 128) continue;
          minX = Math.min(minX, x); minY = Math.min(minY, y);
          maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        }
      }
      if (maxX >= minX && maxY >= minY) {
        const headWidth = (maxX - minX + 1) / decoded.width;
        return {
          ...DEFAULT_ATTACHMENT,
          anchor: { x: (minX + maxX + 1) / (2 * decoded.width), y: minY / decoded.height },
          width: clamp(headWidth * 1.35, 0.14, 0.9),
          artAnchor: { ...DEFAULT_ATTACHMENT.artAnchor },
        };
      }
    }
    const pivot = rig?.pivot || {};
    return {
      ...DEFAULT_ATTACHMENT,
      anchor: {
        x: clamp(Number.isFinite(Number(pivot.x)) ? Number(pivot.x) : 0.5),
        y: clamp((Number.isFinite(Number(pivot.y)) ? Number(pivot.y) : 0.38) - 0.18),
      },
      artAnchor: { ...DEFAULT_ATTACHMENT.artAnchor },
    };
  }

  function normalizeHeadFrameAttachment(raw, fallbackRig) {
    const fallback = deriveAttachmentFromHeadRig(fallbackRig);
    if (!raw) return fallback;
    const anchor = raw.anchor || raw.point || {};
    const artAnchor = raw.artAnchor || {};
    return {
      enabled: raw.enabled !== false,
      coordinateSpace: 'sprite-normalized-top-left',
      fit: 'head-frame',
      anchor: { x: clamp(anchor.x ?? raw.x ?? fallback.anchor.x), y: clamp(anchor.y ?? raw.y ?? fallback.anchor.y) },
      headWidth: clamp(raw.headWidth ?? fallback.headWidth, 0.02, 1),
      heightScale: clamp(raw.heightScale ?? 1, 0.2, 3),
      skewXDeg: clamp(raw.skewXDeg ?? 0, -45, 45),
      skewYDeg: clamp(raw.skewYDeg ?? 0, -45, 45),
      bend: clamp(raw.bend ?? 0, -150, 150),
      taper: clamp(raw.taper ?? 0, -0.8, 0.8),
      rotationDeg: Math.max(-180, Math.min(180, Number(raw.rotationDeg ?? raw.rotDeg) || 0)),
      flipX: raw.flipX === true || raw.mirrorX === true,
      artAnchor: { x: clamp(artAnchor.x ?? fallback.artAnchor.x), y: clamp(artAnchor.y ?? fallback.artAnchor.y) },
    };
  }

  const isHeadFrame = raw => raw?.fit === 'head-frame';

  function normalizeAttachment(raw, fallbackRig = null) {
    if (!raw || isHeadFrame(raw)) return normalizeHeadFrameAttachment(raw, fallbackRig);
    const fallback = deriveLegacyAttachment(fallbackRig);
    const anchor = raw.anchor || raw.point || {};
    const artAnchor = raw.artAnchor || raw.sourceAnchor || {};
    return {
      enabled: raw.enabled !== false,
      coordinateSpace: 'sprite-normalized-top-left',
      anchor: {
        x: clamp(anchor.x ?? raw.x ?? fallback.anchor.x),
        y: clamp(anchor.y ?? raw.y ?? fallback.anchor.y),
      },
      width: clamp(raw.width ?? raw.scale ?? fallback.width, 0.02, 2),
      heightScale: clamp(raw.heightScale ?? fallback.heightScale ?? 1, 0.2, 3),
      skewXDeg: clamp(raw.skewXDeg ?? fallback.skewXDeg ?? 0, -45, 45),
      rotationDeg: Math.max(-180, Math.min(180, Number(raw.rotationDeg ?? raw.rotDeg ?? fallback.rotationDeg) || 0)),
      flipX: raw.flipX === true || raw.mirrorX === true || fallback.flipX === true,
      artAnchor: {
        x: clamp(artAnchor.x ?? fallback.artAnchor.x),
        y: clamp(artAnchor.y ?? fallback.artAnchor.y),
      },
    };
  }

  async function loadBestiary() {
    if (bestiaryPromise) return bestiaryPromise;
    if (typeof fetch !== 'function') return {};
    bestiaryPromise = fetch(BESTIARY_URL, { cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        const map = {};
        for (const record of data?.creatures || []) if (record?.id) map[normalizeKind(record.id)] = record;
        return map;
      })
      .catch(error => { debugState.lastError = `bestiary: ${error.message}`; return {}; });
    return bestiaryPromise;
  }

  async function attachmentForKind(kind) {
    const normalized = normalizeKind(kind);
    const liveRig = headRigForKind(normalized);
    const previewRig = previewRigForKind(normalized); // Lets Save rig for game preview immediately test hat placement without committing the bestiary.
    const hatPreview = previewHatForKind(normalized);
    if (hatPreview) {
      debugState.lastAttachmentSource = 'hat-preview';
      return normalizeAttachment(hatPreview, previewRig?.weightMap ? previewRig : liveRig);
    }
    if (previewRig?.hatAttachment) {
      debugState.lastAttachmentSource = 'browser-preview';
      return normalizeAttachment(previewRig.hatAttachment, previewRig);
    }
    const committed = await loadBestiary();
    const record = committed?.[normalized];
    const base = normalizeKind(window.HobunjiAnimalHeadRigSpecies?.baseSpeciesFor?.(normalized) || normalized);
    const baseRecord = base !== normalized ? committed?.[base] : null; // Den-Mothers and alpha variants share the base sprite, so they inherit its committed hat fit like the browser previews do.
    const authored = record?.hatAttachment || record?.headRig?.hatAttachment || liveRig?.hatAttachment
      || baseRecord?.hatAttachment || baseRecord?.headRig?.hatAttachment || null;
    debugState.lastAttachmentSource = authored ? 'authored' : 'derived-head-rig';
    return normalizeAttachment(authored, previewRig || liveRig);
  }

  function normalizeHatId(appearanceOrId) {
    if (typeof appearanceOrId === 'string') return appearanceOrId;
    return String(appearanceOrId?.animalHatId || appearanceOrId?.hatId || appearanceOrId?.animalHat?.id || 'none');
  }

  async function ensureCosmetics() {
    if (cosmeticsPromise) return cosmeticsPromise;
    if (!window.NpcAvatarPreview?.ensurePortraitCosmetics) return null;
    cosmeticsPromise = window.NpcAvatarPreview.ensurePortraitCosmetics({ assetBase: ASSET_BASE, configBase: CONFIG_BASE })
      .catch(error => { debugState.lastError = `cosmetics: ${error.message}`; return null; });
    return cosmeticsPromise;
  }

  const hatBaseId = id => String(id || '').split('::').pop();
  const isHatForAnimals = id => !NOT_FOR_ANIMALS.has(hatBaseId(id));

  async function hatOptions() {
    const cosmetics = await ensureCosmetics();
    return Array.isArray(cosmetics?.hatOptions) ? cosmetics.hatOptions.filter(option => isHatForAnimals(option?.id)) : [];
  }

  async function resolveHatOption(hatId) {
    if (!hatId || hatId === 'none') return null;
    const cosmetics = await ensureCosmetics();
    return cosmetics?.optionCache?.get(hatId)
      || cosmetics?.hatOptions?.find(option => option?.id === hatId || option?.originalId === hatId)
      || null;
  }

  function resolveLayers(option) {
    if (!option) return [];
    try {
      const layers = typeof window.resolveOptionLayers === 'function'
        ? window.resolveOptionLayers(option, null)
        : option.layers;
      return Array.isArray(layers) ? layers.filter(layer => layer?.url) : [];
    } catch (_) {
      return Array.isArray(option.layers) ? option.layers.filter(layer => layer?.url) : [];
    }
  }

  function assetUrl(path) {
    const raw = String(path || '').trim();
    if (!raw) return '';
    if (/^(?:data:|blob:|https?:)/i.test(raw)) return raw;
    const clean = raw.replace(/^\.\/assets\//, '').replace(/^assets\//, '').replace(/^\.\//, '');
    return new URL(clean, ASSET_BASE).href;
  }

  function loadImage(url) {
    if (imageCache.has(url)) return imageCache.get(url);
    if (typeof Image === 'undefined') return Promise.resolve(null);
    const promise = new Promise(resolve => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = url;
    });
    imageCache.set(url, promise);
    return promise;
  }

  function makeCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  }

  async function opaqueCrop(url) {
    if (cropCache.has(url)) return cropCache.get(url);
    const promise = (async () => {
      const image = await loadImage(url);
      if (!image || typeof document === 'undefined') return null;
      const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
      const source = makeCanvas(width, height), ctx = source.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, width, height);
      let data;
      try { data = ctx.getImageData(0, 0, width, height).data; } catch (_) { return { canvas: source, width, height }; }
      let minX = width, minY = height, maxX = -1, maxY = -1;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (data[(y * width + x) * 4 + 3] < 8) continue;
          minX = Math.min(minX, x); minY = Math.min(minY, y);
          maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        }
      }
      if (maxX < minX || maxY < minY) return null;
      const cropWidth = maxX - minX + 1, cropHeight = maxY - minY + 1;
      const crop = makeCanvas(cropWidth, cropHeight);
      crop.getContext('2d').drawImage(source, minX, minY, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
      return { canvas: crop, width: cropWidth, height: cropHeight };
    })();
    cropCache.set(url, promise);
    return promise;
  }

  function drawAttachedLayer(ctx, crop, attachment, targetWidth, targetHeight) {
    if (!crop?.canvas || !attachment?.enabled) return;
    const drawWidth = Math.max(1, attachment.width * targetWidth);
    const drawHeight = drawWidth * crop.height / Math.max(1, crop.width) * attachment.heightScale; // Vertical hat scaling only.
    const ax = attachment.anchor.x * targetWidth;
    const ay = attachment.anchor.y * targetHeight;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(attachment.rotationDeg * Math.PI / 180);
    ctx.transform(1, 0, Math.tan(attachment.skewXDeg * Math.PI / 180), 1, 0, 0); // Skew around the authored anchor.
    if (attachment.flipX) ctx.scale(-1, 1); // Species-level mirror keeps the authored art anchor pinned while reversing asymmetric hat art.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(crop.canvas, -attachment.artAnchor.x * drawWidth, -attachment.artAnchor.y * drawHeight, drawWidth, drawHeight);
    ctx.restore();
  }

  // ---- head-frame model: pure geometry shared by the compositor, the Hats tab and the tests ----
  const DEG = Math.PI / 180;
  const headFrameScale = (attachment, spriteWidth) => attachment.headWidth * spriteWidth / STANDARD_HEAD.width; // Sprite px per hat-canvas px.

  // Hat-canvas x offset from the brow (already mirrored when flipX) -> vertical scale and lift of that column.
  function warpAt(attachment, xs) {
    const t = xs / WARP_HALF_WIDTH;
    return {
      scaleY: Math.max(0.05, attachment.heightScale * (1 + attachment.taper * t)),
      lift: attachment.bend * t * t + Math.tan(attachment.skewYDeg * DEG) * xs,
    };
  }

  // Where a pixel of the standard 234x173 hat canvas lands on the creature sprite (sprite px).
  function hatPointToSprite(attachment, spriteWidth, spriteHeight, x, y) {
    const scale = headFrameScale(attachment, spriteWidth);
    const dx = x - attachment.artAnchor.x * HAT_CANVAS.width;
    const dy = y - attachment.artAnchor.y * HAT_CANVAS.height;
    const xs = attachment.flipX ? -dx : dx;
    const warp = warpAt(attachment, xs);
    const ly = dy * warp.scaleY + warp.lift;
    const px = scale * (xs + Math.tan(attachment.skewXDeg * DEG) * ly), py = scale * ly;
    const cos = Math.cos(attachment.rotationDeg * DEG), sin = Math.sin(attachment.rotationDeg * DEG);
    return { x: attachment.anchor.x * spriteWidth + px * cos - py * sin, y: attachment.anchor.y * spriteHeight + px * sin + py * cos };
  }

  // Opaque bounds of a whole hat image (image px). Null when the pixels can't be read; callers then assume the full image.
  function opaqueRect(url, image) {
    if (rectCache.has(url)) return rectCache.get(url);
    let rect = null;
    try {
      const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
      const canvas = makeCanvas(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, width, height);
      const data = ctx.getImageData(0, 0, width, height).data;
      let minX = width, minY = height, maxX = -1, maxY = -1;
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3] < 8) continue;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      if (maxX >= minX) rect = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    } catch (_) { rect = null; }
    rectCache.set(url, rect);
    return rect;
  }

  // Where the drawn hat reaches on the sprite, as a normalized {x, y, width, height}: portraits widen their crop to include it.
  function hatBoundsOnSprite(layers, attachment, spriteWidth, spriteHeight) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const layer of layers) {
      const image = layer.asset, iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
      const area = layer.frame && layer.frame.width > 0 ? layer.frame : { x: 0, y: 0, width: iw, height: ih };
      const rect = layer.rect || { x: area.x, y: area.y, width: area.width, height: area.height };
      for (let i = 0; i <= 6; i += 1) for (let j = 0; j <= 6; j += 1) { // The bend/taper warp is smooth, so a 7x7 grid over the opaque box is plenty.
        const p = hatPointToSprite(attachment, spriteWidth, spriteHeight,
          (rect.x + rect.width * i / 6 - area.x) * HAT_CANVAS.width / area.width, (rect.y + rect.height * j / 6 - area.y) * HAT_CANVAS.height / area.height);
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
      }
    }
    if (!(x1 > x0 && y1 > y0)) return null;
    const left = clamp(x0 / spriteWidth), top = clamp(y0 / spriteHeight);
    return { x: left, y: top, width: clamp(x1 / spriteWidth) - left, height: clamp(y1 / spriteHeight) - top };
  }

  // Draws one hat layer (an Image/canvas holding the standard hat canvas, or a padded PNG plus its `frame`).
  // No warp = one drawImage; bend/taper/skewY redraw it as 1px columns, each lifted/scaled by hatPointToSprite's math.
  function drawHeadFrameLayer(ctx, source, attachment, targetWidth, targetHeight, frame = null) {
    if (!source || !attachment?.enabled) return;
    const sourceWidth = source.naturalWidth || source.width, sourceHeight = source.naturalHeight || source.height;
    if (!sourceWidth || !sourceHeight) return;
    const area = frame && frame.width > 0 && frame.height > 0 ? frame : { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
    const scale = headFrameScale(attachment, targetWidth);
    const brow = { x: attachment.artAnchor.x * HAT_CANVAS.width, y: attachment.artAnchor.y * HAT_CANVAS.height };
    ctx.save();
    ctx.translate(attachment.anchor.x * targetWidth, attachment.anchor.y * targetHeight);
    ctx.rotate(attachment.rotationDeg * DEG);
    ctx.transform(1, 0, Math.tan(attachment.skewXDeg * DEG), 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    if (!attachment.bend && !attachment.taper && !attachment.skewYDeg) {
      ctx.scale(attachment.flipX ? -scale : scale, scale);
      ctx.drawImage(source, area.x, area.y, area.width, area.height, -brow.x, -brow.y * attachment.heightScale, HAT_CANVAS.width, HAT_CANVAS.height * attachment.heightScale);
    } else {
      ctx.scale(scale, scale);
      const columns = HAT_CANVAS.width, columnSource = area.width / columns;
      for (let i = 0; i < columns; i += 1) {
        const dx = i + 0.5 - brow.x, xs = attachment.flipX ? -dx : dx;
        const warp = warpAt(attachment, xs);
        const destX = attachment.flipX ? -(i + 1 - brow.x) : i - brow.x;
        ctx.drawImage(source, area.x + i * columnSource, area.y, columnSource, area.height,
          destX - 0.2, -brow.y * warp.scaleY + warp.lift, 1.4, HAT_CANVAS.height * warp.scaleY); // 0.4px overlap hides seams between columns.
      }
    }
    ctx.restore();
  }

  async function composeWithHat(baseSource, kind, appearanceOrId = {}, options = {}) {
    if (!baseSource || typeof document === 'undefined') return baseSource;
    const hatId = normalizeHatId(appearanceOrId);
    if (!hatId || hatId === 'none' || !isHatForAnimals(hatId)) return baseSource;
    const option = await resolveHatOption(hatId);
    if (!option) return baseSource;
    const attachment = normalizeAttachment(options.attachment || await attachmentForKind(kind), headRigForKind(kind));
    if (!attachment.enabled) return baseSource;
    const layers = resolveLayers(option);
    if (!layers.length) return baseSource;
    const width = Number(baseSource.width || baseSource.naturalWidth) || 0;
    const height = Number(baseSource.height || baseSource.naturalHeight) || 0;
    if (!width || !height) return baseSource;
    const headFrame = isHeadFrame(attachment);
    const prepared = [];
    for (const layer of layers) {
      const url = assetUrl(layer.url);
      const asset = url ? (headFrame ? await loadImage(url) : await opaqueCrop(url)) : null; // Head-frame layers keep their whole canvas so front and back stay registered.
      if (asset) prepared.push({ asset, pos: layer.pos || 'front', url, frame: layer.frame || null, rect: headFrame ? opaqueRect(url, asset) : null });
    }
    if (!prepared.length) return baseSource;
    const drawLayer = (ctx, layer) => headFrame
      ? drawHeadFrameLayer(ctx, layer.asset, attachment, width, height, layer.frame)
      : drawAttachedLayer(ctx, layer.asset, attachment, width, height);
    const output = makeCanvas(width, height), ctx = output.getContext('2d');
    for (const layer of prepared) if (layer.pos === 'back') drawLayer(ctx, layer); // Back layers sit behind the animal...
    ctx.drawImage(baseSource, 0, 0, width, height);
    for (const layer of prepared) if (layer.pos !== 'back') drawLayer(ctx, layer); // ...front layers over it.
    debugState.lastKind = normalizeKind(kind);
    debugState.lastHatId = hatId;
    debugState.lastError = null;
    output.__hobunjiAnimalNpcHat = {
      kind: debugState.lastKind, hatId,
      attachment: { ...attachment, anchor: { ...attachment.anchor }, artAnchor: { ...attachment.artAnchor } },
      bounds: headFrame ? hatBoundsOnSprite(prepared, attachment, width, height) : null, // Normalized sprite rect the hat covers (portraits widen their crop to it).
    };
    return output;
  }

  window.AnimalNpcHeadwear = Object.freeze({
    DEFAULT_ATTACHMENT,
    DEFAULT_HEAD_FRAME_ATTACHMENT,
    HAT_CANVAS,
    STANDARD_HEAD,
    normalizeAttachment,
    deriveAttachmentFromHeadRig,
    previewRigForKind,
    previewHatForKind,
    attachmentForKind,
    hatOptions,
    isHatForAnimals,
    resolveHatOption,
    hatPointToSprite,
    drawHeadFrameLayer,
    composeWithHat,
    getDebug: () => ({ ...debugState }),
  });
})();
